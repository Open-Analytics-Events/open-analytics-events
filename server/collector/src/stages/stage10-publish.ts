import { AsyncLocalStorage } from "node:async_hooks";
import type { Attributes } from "@opentelemetry/api";
import type { OaeCloudEvent } from "@openanalyticsevents/server-core";
import { withPublishSpan } from "../telemetry.ts";
import type { Sink, SourceConfig } from "../types.ts";

export interface PublishItem {
  readonly cloudEvent: OaeCloudEvent;
  readonly quarantine: boolean;
  readonly rejectionReason?: string;
}

export interface PublishStats {
  quarantineDropped: number;
  optionalDropped: number;
  optionalFailed: number;
  dedupDropped: number;
  consentDropped: number;
}

export interface RetryOptions {
  /** Number of retries after the initial attempt (default 3). */
  readonly maxRetries?: number;
  /** Base backoff delay in ms (default 100). */
  readonly baseDelayMs?: number;
  /** Random source in [0, 1) for jitter (default Math.random). */
  readonly random?: () => number;
}

export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_RETRY_BASE_MS = 100;
export const DEFAULT_OPTIONAL_QUEUE_CAPACITY = 1024;

export type PublishResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 503; readonly retryAfter: number };

export function sinksForSource(source: SourceConfig, sinks: readonly Sink[]): readonly Sink[] {
  if (!source.sinks) return sinks;
  const allowed = new Set(source.sinks);
  return sinks.filter((s) => allowed.has(s.name));
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal.aborted) {
    return Promise.reject(new Error("Publish aborted"));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Publish aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function publishAttributes(events: readonly OaeCloudEvent[]): Attributes {
  const first = events[0]!;
  const one = events.length === 1;
  return {
    "cloudevents.event_id": one ? first.id : events.map((event) => event.id),
    "cloudevents.event_source": one ? first.source : events.map((event) => event.source),
    "cloudevents.event_spec_version": one
      ? first.specversion
      : events.map((event) => event.specversion),
    "cloudevents.event_type": one ? first.type : events.map((event) => event.type),
    "oae.source_id": first.source.replace(/^urn:oae:/, ""),
    ...(one
      ? {
          "oae.call": first.eventname !== undefined ? "track" : first.type.split(".").at(-2),
        }
      : {}),
    ...(one && first.sessionid !== undefined ? { "session.id": first.sessionid } : {}),
  };
}

async function publishAttempt(
  sink: Sink,
  events: readonly OaeCloudEvent[],
  signal: AbortSignal,
): Promise<void> {
  return withPublishSpan(
    sink.name,
    publishAttributes(events),
    events.map((event) => event.traceparent),
    () => sink.publish(events, signal),
  );
}

/**
 * Publishes `events` to `sink`, retrying up to `maxRetries` times with exponential backoff
 * (base `baseDelayMs` with jitter).
 */
export async function publishWithRetry(
  sink: Sink,
  events: readonly OaeCloudEvent[],
  signal: AbortSignal,
  retry: RetryOptions = {},
): Promise<void> {
  const maxRetries = retry.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = retry.baseDelayMs ?? DEFAULT_RETRY_BASE_MS;
  const random = retry.random ?? Math.random;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await publishAttempt(sink, events, signal);
      return;
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries || signal.aborted) {
        throw lastError;
      }
      const exp = baseDelayMs * 2 ** attempt;
      const delayMs = Math.round(exp * (0.5 + 0.5 * random()));
      await sleepAbortable(delayMs, signal);
    }
  }
  throw lastError;
}

export interface OptionalSinkQueueOptions {
  readonly capacity?: number;
  readonly retry?: RetryOptions;
  readonly stats: PublishStats;
  readonly onError?: (sinkName: string) => void;
}

interface SinkLane {
  readonly batches: {
    readonly events: readonly OaeCloudEvent[];
    /** Runs a function in the async context of the request that enqueued the batch. */
    readonly inRequest: <T>(run: () => T) => T;
  }[];
  done: Promise<void> | null;
}

/**
 * Bounded background queues for optional sinks, one per sink, so a slow sink delays no other.
 * Enqueueing never blocks the HTTP response; when a sink's queue is full, its batch is dropped
 * and counted in `stats.optionalDropped`.
 */
export class OptionalSinkQueue {
  readonly #capacity: number;
  readonly #retry: RetryOptions;
  readonly #stats: PublishStats;
  readonly #onError: ((sinkName: string) => void) | undefined;
  readonly #lanes = new Map<Sink, SinkLane>();

  constructor(options: OptionalSinkQueueOptions) {
    this.#capacity = options.capacity ?? DEFAULT_OPTIONAL_QUEUE_CAPACITY;
    this.#retry = options.retry ?? {};
    this.#stats = options.stats;
    this.#onError = options.onError;
  }

  /** Batches waiting, over all sinks; the ones being published do not count. */
  get size(): number {
    let total = 0;
    for (const lane of this.#lanes.values()) total += lane.batches.length;
    return total;
  }

  enqueue(sink: Sink, events: readonly OaeCloudEvent[]): boolean {
    let lane = this.#lanes.get(sink);
    if (!lane) {
      lane = { batches: [], done: null };
      this.#lanes.set(sink, lane);
    }
    if (lane.batches.length >= this.#capacity) {
      this.#stats.optionalDropped += events.length;
      return false;
    }
    lane.batches.push({ events, inRequest: AsyncLocalStorage.snapshot() });
    lane.done ??= this.#pump(sink, lane);
    return true;
  }

  /** Resolves when nothing is queued or being published. */
  async drain(): Promise<void> {
    let busy = this.#running();
    while (busy.length > 0) {
      await Promise.all(busy);
      busy = this.#running();
    }
  }

  #running(): Promise<void>[] {
    return [...this.#lanes.values()].flatMap((lane) => (lane.done ? [lane.done] : []));
  }

  async #pump(sink: Sink, lane: SinkLane): Promise<void> {
    // Yield first, so `lane.done` is assigned before this function can clear it.
    await Promise.resolve();
    let batch = lane.batches.shift();
    while (batch) {
      const { events, inRequest } = batch;
      try {
        await inRequest(() =>
          publishWithRetry(sink, events, new AbortController().signal, this.#retry),
        );
      } catch {
        this.#stats.optionalFailed += events.length;
        this.#onError?.(sink.name);
      }
      batch = lane.batches.shift();
    }
    lane.done = null;
  }
}

/**
 * Stage 10: publish accepted CloudEvents to main sinks and quarantined events to dead-letter sinks.
 * Required sinks (and configured dead-letter sinks for quarantined events) are awaited with retries;
 * failure returns 503 with `Retry-After`. Optional sinks are enqueued to the background queue.
 */
export async function publishEvents(
  items: readonly PublishItem[],
  options: {
    readonly source: SourceConfig;
    readonly sinks: readonly Sink[];
    readonly signal: AbortSignal;
    readonly stats: PublishStats;
    readonly retry?: RetryOptions;
    readonly optionalQueue?: OptionalSinkQueue;
    readonly onOptionalError?: (sinkName: string) => void;
  },
): Promise<PublishResult> {
  if (items.length === 0) return { ok: true };

  const enabled = sinksForSource(options.source, options.sinks);
  const mainSinks = enabled.filter((s) => !s.deadLetter);
  const dlqSinks = enabled.filter((s) => s.deadLetter);

  const mainEvents: OaeCloudEvent[] = [];
  const quarantinedEvents: OaeCloudEvent[] = [];

  for (const item of items) {
    if (item.quarantine || item.rejectionReason !== undefined) {
      quarantinedEvents.push({
        ...item.cloudEvent,
        dlqreason: item.rejectionReason ?? "unplanned_event",
      } as OaeCloudEvent);
    } else {
      mainEvents.push(item.cloudEvent);
    }
  }

  if (quarantinedEvents.length > 0) {
    if (dlqSinks.length === 0) {
      options.stats.quarantineDropped += quarantinedEvents.length;
    } else {
      for (const sink of dlqSinks) {
        try {
          await publishWithRetry(sink, quarantinedEvents, options.signal, options.retry);
        } catch {
          return { ok: false, status: 503, retryAfter: 5 };
        }
      }
    }
  }

  if (mainEvents.length > 0) {
    const requiredSinks = mainSinks.filter((s) => s.required);
    const optionalSinks = mainSinks.filter((s) => !s.required);

    for (const sink of requiredSinks) {
      try {
        await publishWithRetry(sink, mainEvents, options.signal, options.retry);
      } catch {
        return { ok: false, status: 503, retryAfter: 5 };
      }
    }

    for (const sink of optionalSinks) {
      if (options.optionalQueue) {
        options.optionalQueue.enqueue(sink, mainEvents);
      } else {
        try {
          await publishWithRetry(sink, mainEvents, options.signal, options.retry);
        } catch {
          options.stats.optionalFailed += mainEvents.length;
          options.onOptionalError?.(sink.name);
        }
      }
    }
  }

  return { ok: true };
}
