import type { SendResult, Transport } from "./transport.ts";
import type { Message, Sources, Stamped } from "./types.ts";

export type ReportCode =
  | "delivered"
  | "rejected"
  | "failed"
  | "retries_exhausted"
  | "queue_full"
  | "too_large"
  | "invalid"
  | "no_consent"
  | "closed";

export interface Report {
  code: ReportCode;
  messageId: string;
  /** What the library knows of the reason. */
  detail?: string;
}

/** Whether messages may leave: `pending` holds them in the queue, `refused` drops them. */
export type Consent = "granted" | "pending" | "refused";

export interface DeliveryOptions {
  /** The consent to start with (default `granted`). */
  consent?: Consent;
  maxBatchSize?: number;
  flushIntervalMs?: number;
  maxQueueSize?: number;
  maxMessageBytes?: number;
  maxRequestBytes?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  closeTimeoutMs?: number;
  onReport?: (report: Report) => void;
}

export const DELIVERY_DEFAULTS = {
  maxBatchSize: 20,
  flushIntervalMs: 5000,
  maxQueueSize: 1000,
  maxMessageBytes: 32_768,
  maxRequestBytes: 512_000,
  maxRetries: 5,
  retryBaseDelayMs: 1000,
  retryMaxDelayMs: 30_000,
  closeTimeoutMs: 10_000,
} as const;

interface Item {
  message: Stamped;
  queuedAt: number;
}

interface Flight {
  items: Item[];
  payload: unknown;
  attempts: number;
}

interface Waiter {
  pending: Set<string>;
  resolve: () => void;
}

/** The queue and the one request in flight: the client delivery rules of the binding. */
export class Delivery {
  private readonly options: Required<Omit<DeliveryOptions, "onReport" | "consent">>;
  private consent: Consent;
  private readonly onReport: ((report: Report) => void) | undefined;
  private queue: Item[] = [];
  private flight: Flight | undefined;
  private waiters: Waiter[] = [];
  private flushing = false;
  private closing: Promise<void> | undefined;
  private closed: (() => void) | undefined;
  private cancelFlush: (() => void) | undefined;
  private cancelRetry: (() => void) | undefined;
  private cancelDeadline: (() => void) | undefined;

  private readonly transport: Transport;
  private readonly sources: Sources;

  constructor(transport: Transport, sources: Sources, options: DeliveryOptions = {}) {
    this.transport = transport;
    this.sources = sources;
    const { onReport, consent = "granted", ...rest } = options;
    this.consent = consent;
    this.onReport = onReport;
    this.options = { ...DELIVERY_DEFAULTS, ...defined(rest) };
  }

  /** Takes the message of a call; `undefined` stands for a call that cannot be sent. */
  add(messageId: string, message: Message | undefined): void {
    if (this.closing) return this.report("closed", messageId);
    if (!message) return this.report("invalid", messageId);
    if (this.consent === "refused") return this.report("no_consent", messageId);
    const now = this.sources.clock();
    if (this.isTooLarge(message, now)) return this.report("too_large", messageId);
    // The library always sends a messageId (M-message-id): from here on the message has it.
    this.queue.push({ message: { ...message, messageId }, queuedAt: now });
    const dropped = this.queue.length > this.options.maxQueueSize ? this.queue.shift() : undefined;
    if (dropped) this.report("queue_full", dropped.message.messageId);
    this.pump();
  }

  /** Releases what is held, or drops it; what is already on the wire is not retried once refused. */
  setConsent(granted: boolean): void {
    this.consent = granted ? "granted" : "refused";
    if (!granted) {
      const items = this.queue.splice(0);
      if (this.flight && this.cancelRetry) {
        items.unshift(...this.flight.items);
        this.cancelRetry();
        this.cancelRetry = undefined;
        this.flight = undefined;
      }
      for (const item of items) this.report("no_consent", item.message.messageId);
    }
    this.pump();
  }

  /** Resolves when everything queued now is reported; at once while messages are held for consent. */
  flush(): Promise<void> {
    if (this.consent === "pending") return Promise.resolve();
    const items = [...(this.flight?.items ?? []), ...this.queue];
    if (items.length === 0) return Promise.resolve();
    const done = new Promise<void>((resolve) => {
      this.waiters.push({ pending: new Set(items.map((i) => i.message.messageId)), resolve });
    });
    this.flushing = this.queue.length > 0;
    this.pump();
    return done;
  }

  /**
   * Gives what is in flight and queued to a way of sending that returns no answer, such as a beacon
   * when a page goes away. What `send` accepts is reported `delivered`; what it refuses stays.
   */
  handOver<P>(
    beacon: Transport<P>,
    maxBytes: number,
    send: (payload: P) => boolean,
    detail: string,
  ): void {
    if (this.consent !== "granted") return;
    const sentAt = new Date(this.sources.clock()).toISOString();
    const offer = (items: Item[]): number => {
      const encode = (count: number) =>
        beacon.encode(items.slice(0, count).map((item) => ({ ...item.message, sentAt })));
      let count = Math.min(items.length, this.options.maxBatchSize);
      let request = encode(count);
      while (count > 1 && request.bytes > maxBytes) request = encode(--count);
      return request.bytes <= maxBytes && send(request.payload) ? count : 0;
    };
    const taken: Item[] = [];
    const flight = this.flight;
    if (flight) {
      // The request in flight may not survive the page; the receiver drops the duplicate by messageId.
      const count = offer(flight.items);
      taken.push(...flight.items.splice(0, count));
      if (flight.items.length === 0) {
        this.cancelRetry?.();
        this.flight = undefined;
      }
    }
    while (!this.flight && this.queue.length > 0) {
      const count = offer(this.queue);
      if (count === 0) break;
      taken.push(...this.queue.splice(0, count));
    }
    for (const item of taken) this.report("delivered", item.message.messageId, detail);
    this.pump();
  }

  /** Stops taking calls, sends what is queued and gives up after `closeTimeoutMs`. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closing = new Promise((resolve) => (this.closed = resolve));
    this.cancelDeadline = this.sources.schedule(this.options.closeTimeoutMs, () => this.abandon());
    // What is held for consent can no longer be sent.
    if (this.consent === "pending") this.abandon();
    else this.pump();
    return this.closing;
  }

  private isTooLarge(message: Message, now: number): boolean {
    const sent = { ...message, sentAt: new Date(now).toISOString() };
    return (
      this.transport.sizeOf(sent) > this.options.maxMessageBytes ||
      this.transport.encode([sent]).bytes > this.options.maxRequestBytes
    );
  }

  /** Sends when nothing is in flight and the batching rule asks for it, and keeps the timer right. */
  private pump(): void {
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    if (this.queue.length === 0) this.flushing = false;
    const oldest = this.queue[0];
    if (this.consent === "granted" && !this.flight && oldest) {
      const wait = oldest.queuedAt + this.options.flushIntervalMs - this.sources.clock();
      const due =
        this.closing !== undefined ||
        this.flushing ||
        this.queue.length >= this.options.maxBatchSize ||
        wait <= 0;
      if (due) this.send();
      else this.cancelFlush = this.sources.schedule(wait, () => this.pump());
    }
    if (this.closing && !this.flight && this.queue.length === 0) this.finish();
  }

  private send(): void {
    const sentAt = new Date(this.sources.clock()).toISOString();
    const encode = (count: number) =>
      this.transport.encode(
        this.queue.slice(0, count).map((item) => ({ ...item.message, sentAt })),
      );
    let count = Math.min(this.queue.length, this.options.maxBatchSize);
    let request = encode(count);
    while (count > 1 && request.bytes > this.options.maxRequestBytes) request = encode(--count);
    const items = this.queue.splice(0, count);
    this.flushing &&= this.queue.length > 0;
    this.flight = { items, payload: request.payload, attempts: 0 };
    this.attempt(this.flight);
  }

  private attempt(flight: Flight): void {
    flight.attempts++;
    const settle = (result: SendResult) => this.settle(flight, result);
    const failed = (error: unknown) => settle({ kind: "retry", detail: String(error) });
    try {
      this.transport.send(flight.payload).then(settle, failed);
    } catch (error) {
      void Promise.resolve(error).then(failed);
    }
  }

  private settle(flight: Flight, result: SendResult): void {
    if (this.flight !== flight) return; // given up by close
    if (result.kind === "retry" && flight.attempts <= this.options.maxRetries) {
      if (this.consent === "refused") return this.drop(flight);
      this.cancelRetry = this.sources.schedule(this.retryDelay(flight, result), () => {
        this.cancelRetry = undefined;
        this.attempt(flight);
      });
      return;
    }
    this.flight = undefined;
    for (const [index, item] of flight.items.entries()) {
      const code =
        result.kind === "retry"
          ? "retries_exhausted"
          : result.kind === "refused"
            ? result.code
            : result.rejected?.includes(index)
              ? "rejected"
              : "delivered";
      this.report(code, item.message.messageId, result.detail);
    }
    this.pump();
  }

  private drop(flight: Flight): void {
    this.flight = undefined;
    for (const item of flight.items) this.report("no_consent", item.message.messageId);
    this.pump();
  }

  private retryDelay(flight: Flight, result: { afterMs?: number; atMs?: number }): number {
    if (result.afterMs !== undefined) return result.afterMs;
    if (result.atMs !== undefined) return Math.max(0, result.atMs - this.sources.clock());
    const { retryBaseDelayMs, retryMaxDelayMs } = this.options;
    const ceiling = Math.min(retryMaxDelayMs, retryBaseDelayMs * 2 ** (flight.attempts - 1));
    return Math.round(this.sources.random() * ceiling);
  }

  /** The close timeout: what is in flight, then what is queued, is dropped. */
  private abandon(): void {
    const items = [...(this.flight?.items ?? []), ...this.queue];
    this.flight = undefined;
    this.queue = [];
    this.cancelRetry?.();
    for (const item of items) this.report("closed", item.message.messageId);
    this.finish();
  }

  private finish(): void {
    this.cancelDeadline?.();
    this.cancelFlush?.();
    this.closed?.();
  }

  private report(code: ReportCode, messageId: string, detail?: string): void {
    try {
      this.onReport?.({ code, messageId, ...(detail ? { detail } : {}) });
    } catch {
      // The application's callback must not stop delivery.
    }
    this.waiters = this.waiters.filter((waiter) => {
      waiter.pending.delete(messageId);
      if (waiter.pending.size > 0) return true;
      waiter.resolve();
      return false;
    });
  }
}

/** The entries whose value is set, so that `undefined` does not override a default. */
function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
