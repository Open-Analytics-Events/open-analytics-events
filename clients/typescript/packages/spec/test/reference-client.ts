// A reference implementation of the client rules in spec/bindings/http-json.md, written only to run the TCK's
// client cases on a virtual clock. Not a library. Where it and the binding's text disagree, the text wins.
import type { Json, JsonObject } from "./format";

export interface Config {
  writeKey?: string;
  auth?: "basic" | "body";
  contentType?: string;
  anonymousId: string;
  sessionId: string;
  maxBatchSize?: number;
  flushIntervalMs?: number;
  maxQueueSize?: number;
  maxMessageBytes?: number;
  maxRequestBytes?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  closeTimeoutMs?: number;
}

export interface SentRequest {
  atMs: number;
  method: "POST";
  path: "/v1/batch";
  auth: "basic" | "body";
  contentType: string;
  body: Json;
}

export interface Report {
  atMs: number;
  code: string;
  messageId: string;
}

export interface Step {
  identify?: JsonObject;
  track?: JsonObject;
  page?: JsonObject;
  screen?: JsonObject;
  group?: JsonObject;
  alias?: JsonObject;
  advanceMs?: number;
  respond?: { status: number; headers?: Record<string, string>; body?: Json } | { error: string };
  flush?: boolean;
  close?: boolean;
}

export type Outcome =
  | { ok: true; requests: SentRequest[]; reports: Report[] }
  | { ok: false; problem: string; requests: SentRequest[]; reports: Report[] };

interface Queued {
  message: Record<string, Json>;
  id: string;
  callMs: number;
}

interface InFlight {
  request: JsonObject;
  queue: Queued[];
  attempts: number;
  retryAt?: number;
}

const CALLS = ["identify", "track", "page", "screen", "group", "alias"] as const;
const RETRYABLE = new Set([408, 429]);
const RETRY_AFTER = new Set([408, 429, 503]);
const isObject = (value: Json | undefined) =>
  value === undefined || (value !== null && typeof value === "object" && !Array.isArray(value));
const filled = (value: Json | undefined) => typeof value === "string" && value !== "";

/** B-invalid-call: what a library checks itself before it queues a message. */
function isSendable(m: Record<string, Json>): boolean {
  const ids = [m.userId, m.anonymousId].filter((id) => id !== undefined);
  if (ids.length === 0 || !ids.every(filled)) return false;
  if (![m.context, m.traits, m.properties, m.integrations].every(isObject)) return false;
  if (m.type === "track") return filled(m.event) && [...(m.event as string)].length <= 200;
  if (m.type === "group") return filled(m.groupId);
  if (m.type === "alias") return filled(m.userId) && filled(m.previousId);
  return true;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Runs the steps of one client case with the binding's defaults and the case's config. */
export function runClientCase(
  startMs: number,
  ids: string[],
  random: number[],
  config: Config,
  steps: Step[],
): Outcome {
  const c = {
    writeKey: config.writeKey ?? "tck_write_key",
    auth: config.auth ?? "basic",
    contentType: config.contentType ?? "application/json",
    anonymousId: config.anonymousId,
    sessionId: config.sessionId,
    maxBatchSize: config.maxBatchSize ?? 20,
    flushIntervalMs: config.flushIntervalMs ?? 5000,
    maxQueueSize: config.maxQueueSize ?? 1000,
    maxMessageBytes: config.maxMessageBytes ?? 32768,
    maxRequestBytes: config.maxRequestBytes ?? 512000,
    maxRetries: config.maxRetries ?? 5,
    retryBaseDelayMs: config.retryBaseDelayMs ?? 1000,
    retryMaxDelayMs: config.retryMaxDelayMs ?? 30000,
    closeTimeoutMs: config.closeTimeoutMs ?? 10000,
  };
  if (!c.anonymousId || !c.sessionId)
    return {
      ok: false,
      problem: "config needs anonymousId and sessionId",
      requests: [],
      reports: [],
    };

  const requests: SentRequest[] = [];
  const reports: Report[] = [];
  let now = 0;
  let nextId = 0;
  let nextRandom = 0;
  let queue: Queued[] = [];
  let inFlight: InFlight | undefined;
  let flushNow = false;
  let closed = false;
  let closeDeadline: number | undefined;
  let problem: string | undefined;
  const iso = (ms: number) => new Date(startMs + ms).toISOString();

  const report = (code: string, id: string) => reports.push({ atMs: now, code, messageId: id });

  const bodyOf = (items: Queued[]): JsonObject => {
    const body: JsonObject = {
      batch: items.map((item) => ({ ...item.message, sentAt: iso(now) })),
    };
    if (c.auth === "body") body.writeKey = c.writeKey;
    return body;
  };

  const send = (): void => {
    let count = Math.min(queue.length, c.maxBatchSize);
    while (count > 1 && bytes(bodyOf(queue.slice(0, count))) > c.maxRequestBytes) count--;
    const items = queue.slice(0, count);
    queue = queue.slice(count);
    const body = bodyOf(items);
    const request: JsonObject = {
      atMs: now,
      method: "POST",
      path: "/v1/batch",
      auth: c.auth,
      contentType: c.contentType,
      body,
    };
    requests.push(request as unknown as SentRequest);
    inFlight = { request, queue: items, attempts: 1 };
    flushNow = flushNow && queue.length > 0;
  };

  /** Sends when nothing is in flight and the batching rule or a flush asks for it. */
  const maybeSend = (): void => {
    if (queue.length === 0) flushNow = false;
    if (inFlight || queue.length === 0) return;
    const due =
      closed ||
      flushNow ||
      queue.length >= c.maxBatchSize ||
      now >= queue[0]!.callMs + c.flushIntervalMs;
    if (due) send();
  };

  /** close() has given up: what is in flight, then what is queued, is dropped. */
  const abandon = (): void => {
    closeDeadline = undefined;
    for (const item of [...(inFlight?.queue ?? []), ...queue]) report("closed", item.id);
    inFlight = undefined;
    queue = [];
  };

  const advance = (ms: number): void => {
    const end = now + ms;
    for (let guard = 0; ; guard++) {
      if (guard > 10_000) {
        problem ??= "virtual time does not settle";
        now = end;
        return;
      }
      maybeSend();
      if (closeDeadline !== undefined && inFlight === undefined) closeDeadline = undefined; // close resolved
      const due = [
        inFlight?.retryAt,
        closeDeadline,
        inFlight || queue.length === 0 ? undefined : queue[0]!.callMs + c.flushIntervalMs,
      ].filter((t): t is number => t !== undefined && t > now);
      const next = due.length ? Math.min(...due) : undefined;
      if (next === undefined || next > end) {
        now = end;
        maybeSend();
        return;
      }
      now = next;
      if (closeDeadline === now) abandon();
      if (inFlight?.retryAt === now) {
        inFlight.retryAt = undefined;
        requests.push({ ...inFlight.request, atMs: now } as unknown as SentRequest);
        inFlight.attempts++;
      }
    }
  };

  const settle = (): void => {
    if (!inFlight) maybeSend();
  };

  const respond = (response: NonNullable<Step["respond"]>): void => {
    if (!inFlight) {
      problem ??= `respond at ${now} ms without a request waiting`;
      return;
    }
    const current = inFlight;
    inFlight = undefined;
    const retryable =
      "error" in response || RETRYABLE.has(response.status) || response.status >= 500;
    if (retryable) {
      if (current.attempts > c.maxRetries) {
        for (const item of current.queue) report("retries_exhausted", item.id);
        settle();
        return;
      }
      const header =
        "headers" in response && RETRY_AFTER.has(response.status)
          ? response.headers?.["Retry-After"]
          : undefined;
      const seconds = header !== undefined && /^\d+$/.test(header) ? Number(header) : undefined;
      const backoff =
        random[Math.min(nextRandom++, random.length - 1)]! *
        Math.min(c.retryMaxDelayMs, c.retryBaseDelayMs * 2 ** (current.attempts - 1));
      inFlight = {
        ...current,
        retryAt: now + Math.round(seconds !== undefined ? seconds * 1000 : backoff),
      };
      return;
    }
    const rejected =
      "body" in response && response.status === 200 ? rejectedIndexes(response.body) : undefined;
    for (const [index, item] of current.queue.entries()) {
      report(
        rejected?.includes(index)
          ? "rejected"
          : response.status === 400 || response.status === 422
            ? "rejected"
            : response.status === 200
              ? "delivered"
              : "failed",
        item.id,
      );
    }
    settle();
  };

  const close = (): void => {
    closed = true;
    const deadline = now + c.closeTimeoutMs;
    closeDeadline = deadline;
    maybeSend();
    // A retry scheduled after the deadline never happens: close resolves at the deadline.
    if (inFlight?.retryAt !== undefined && inFlight.retryAt > deadline) {
      now = deadline;
      abandon();
    }
  };

  for (const step of steps) {
    const call = CALLS.find((name) => name in step);
    if (call) {
      const id = ids[nextId++];
      if (id === undefined) {
        problem ??= `ids exhausted at call ${nextId}`;
        continue;
      }
      if (closed) {
        report("closed", id);
        continue;
      }
      const fields = step[call]!;
      const message: Record<string, Json> = {
        type: call,
        messageId: id,
        timestamp: fields.timestamp ?? iso(now),
        anonymousId: c.anonymousId,
        ...fields,
        context: {
          sessionId: c.sessionId,
          oae: { specVersion: "1.0" },
          ...(fields.context as JsonObject | undefined),
        },
      };
      if (!isSendable(message)) {
        report("invalid", id);
        continue;
      }
      const alone = bodyOf([{ message, id, callMs: now }]);
      if (
        bytes((alone.batch as Json[])[0]) > c.maxMessageBytes ||
        bytes(alone) > c.maxRequestBytes
      ) {
        report("too_large", id);
        continue;
      }
      queue.push({ message, id, callMs: now });
      if (queue.length > c.maxQueueSize) report("queue_full", queue.shift()!.id);
      maybeSend();
    } else if (step.advanceMs !== undefined) {
      advance(step.advanceMs);
    } else if (step.respond) {
      respond(step.respond);
    } else if (step.flush) {
      flushNow = queue.length > 0;
      maybeSend();
    } else if (step.close) {
      close();
    }
  }
  if (inFlight) problem ??= `a request is still waiting for an answer at ${now} ms`;
  if (queue.length) problem ??= `${queue.length} messages were never sent`;
  return problem ? { ok: false, problem, requests, reports } : { ok: true, requests, reports };
}

function rejectedIndexes(body: Json | undefined): number[] {
  if (body === null || Array.isArray(body) || typeof body !== "object") return [];
  const rejected = body.rejected;
  if (!Array.isArray(rejected)) return [];
  return rejected.flatMap((entry) => {
    const index =
      entry !== null && typeof entry === "object" && !Array.isArray(entry)
        ? entry.index
        : undefined;
    return typeof index === "number" ? [index] : [];
  });
}
