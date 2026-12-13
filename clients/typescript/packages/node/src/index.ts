import {
  Client,
  type ClientOptions,
  type DeliveryOptions,
  fetchSend,
  HttpJsonTransport,
  type HttpJsonOptions,
  type Sources,
  type Transport,
} from "@openanalyticsevents/core";

export type {
  AliasFields,
  GroupFields,
  IdentifyFields,
  PageFields,
  Report,
  ReportCode,
  ScreenFields,
  TrackFields,
  Transport,
} from "@openanalyticsevents/core";

export interface OaeClientOptions extends Omit<DeliveryOptions, "consent">, HttpJsonOptions {
  /** The receiver's base address, such as `https://collect.example`. */
  url: string;
  /** Only for a process that serves one visitor; a server leaves it unset (M-library-anonymous-id). */
  anonymousId?: string;
  /** The session of a call, read at each call; a call may also set `context.sessionId` itself. */
  sessionId?: () => string | undefined;
  context?: ClientOptions["context"];
  traceparent?: ClientOptions["traceparent"];
  /** How long one request may take. */
  requestTimeoutMs?: number;
  /** Send what is queued when the process has nothing left to do (default true). */
  flushOnExit?: boolean;
  /** Replaces HTTP/JSON with another binding; `url` and `writeKey` are then unused. */
  transport?: Transport;
  /** The clock, ids, jitter and timers; replaced in tests. */
  sources?: Partial<Sources>;
}

const LIBRARY = { name: "@openanalyticsevents/node", version: "0.1.0" };

/**
 * The client for Node. `identify` is not remembered: a server serves many users, so each call names its own.
 *
 * Queued messages are sent when the process runs out of work. `process.exit()` and signals skip that:
 * call `await client.close()` first.
 */
export class OaeClient extends Client {
  private readonly onExit: (() => void) | undefined;

  constructor(options: OaeClientOptions) {
    const { flushOnExit = true } = options;
    const timers = exitAwareTimers(flushOnExit);
    super({
      ...options,
      transport:
        options.transport ??
        new HttpJsonTransport(options, fetchSend(options.url, options.requestTimeoutMs)),
      sources: { schedule: timers.schedule, ...options.sources },
      identity: () => ({
        anonymousId: options.anonymousId,
        sessionId: options.sessionId?.(),
      }),
      context: () => ({ library: LIBRARY, ...options.context?.() }),
    });
    if (!flushOnExit) return;
    this.onExit = () => {
      timers.hold();
      void this.close();
    };
    process.once("beforeExit", this.onExit);
  }

  override close(): Promise<void> {
    if (this.onExit) process.removeListener("beforeExit", this.onExit);
    return super.close();
  }
}

/**
 * Timers that do not keep the process alive, so a waiting batch does not delay the exit. Once `hold`
 * is called they do, so that the last requests and their retries finish.
 */
function exitAwareTimers(unref: boolean) {
  const handles = new Set<NodeJS.Timeout>();
  let held = !unref;
  return {
    schedule(delayMs: number, task: () => void) {
      const handle = setTimeout(() => {
        handles.delete(handle);
        task();
      }, delayMs);
      if (!held) handle.unref();
      handles.add(handle);
      return () => {
        clearTimeout(handle);
        handles.delete(handle);
      };
    },
    hold() {
      held = true;
      for (const handle of handles) handle.ref();
    },
  };
}
