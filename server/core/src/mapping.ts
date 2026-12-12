import { CloudEvent } from "cloudevents";
import { cloneLossless } from "./json.ts";
import { partitionKey } from "./partition.ts";
import { typeFor, type CoreCallType } from "./slug.ts";
import { correctTime } from "./time.ts";
import { resolveTraceContext } from "./trace.ts";

export interface IngestMessage {
  readonly type: CoreCallType;
  readonly messageId?: string;
  readonly timestamp?: string;
  readonly sentAt?: string;
  readonly receivedAt?: string;
  readonly writeKey?: string;
  readonly userId?: string;
  readonly anonymousId?: string;
  readonly groupId?: string;
  readonly previousId?: string;
  readonly event?: string;
  readonly name?: string;
  readonly category?: string;
  readonly properties?: Record<string, unknown>;
  readonly traits?: Record<string, unknown>;
  readonly context?: Record<string, unknown>;
  readonly integrations?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface FromIngestOptions {
  readonly sourceId: string;
  readonly typePrefix: string;
  readonly partitionSecret: string;
  readonly receivedAt: string;
  readonly dataschema?: string;
  readonly planned?: { readonly slug: string; readonly major: number };
  readonly coreMajor?: number;
  readonly keepIp?: boolean;
  readonly generateId?: () => string;
  readonly headerTraceparent?: string;
  readonly headerTracestate?: string;
}

export interface OaeCloudEventData {
  readonly userId?: string;
  readonly anonymousId?: string;
  readonly groupId?: string;
  readonly previousId?: string;
  readonly event?: string;
  readonly name?: string;
  readonly category?: string;
  readonly properties?: Record<string, unknown>;
  readonly traits?: Record<string, unknown>;
  readonly context?: Record<string, unknown>;
  readonly integrations?: Record<string, unknown>;
  readonly originalTimestamp?: string;
  readonly sentAt?: string;
  readonly receivedAt: string;
  readonly [key: string]: unknown;
}

export interface OaeCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly dataschema?: string;
  readonly partitionkey: string;
  readonly eventname?: string;
  readonly sessionid?: string;
  readonly traceparent?: string;
  readonly tracestate?: string;
  readonly data: OaeCloudEventData;
}

// `data.originalTimestamp` comes only from `timestamp`; a client's own field of that name is dropped.
const NOT_IN_DATA = new Set(["messageId", "type", "timestamp", "writeKey", "originalTimestamp"]);

const CORE_CALLS = new Set<string>(["identify", "track", "page", "screen", "group", "alias"]);

/**
 * `data.context`: as sent, without the hoisted trace context and, unless kept, the IP address.
 * Returns `undefined` when removing those leaves nothing; a context sent empty stays.
 */
function cleanContext(context: object, keepIp: boolean): Record<string, unknown> | undefined {
  const entries = Object.entries(context);
  const kept = entries.filter(
    ([key, value]) =>
      value !== undefined &&
      key !== "traceparent" &&
      key !== "tracestate" &&
      (keepIp || key !== "ip"),
  );
  if (kept.length === 0 && entries.length > 0) return undefined;
  return cloneLossless(Object.fromEntries(kept));
}

/** Copies a message's fields except `omit`, keeping a `__proto__` key as an own property. */
function copyFields(
  message: IngestMessage,
  omit: ReadonlySet<string>,
  keepIp: boolean,
): Record<string, unknown> {
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(message)) {
    if (value === undefined || omit.has(key)) continue;
    if (key === "context" && value !== null && typeof value === "object" && !Array.isArray(value)) {
      const context = cleanContext(value, keepIp);
      if (context !== undefined) entries.push([key, context]);
      continue;
    }
    entries.push([key, cloneLossless(value)]);
  }
  return Object.fromEntries(entries);
}

/**
 * Pure mapping from an accepted OAE ingest message to a CloudEvents 1.0 JSON object.
 * Uses the official `cloudevents` SDK to construct and validate the envelope.
 */
export function fromIngest(message: IngestMessage, options: FromIngestOptions): OaeCloudEvent {
  const id =
    message.messageId !== undefined && message.messageId.length > 0
      ? message.messageId
      : options.generateId?.();
  if (id === undefined || id.length === 0) {
    throw new RangeError("fromIngest requires message.messageId or options.generateId");
  }

  const receivedAtIso = new Date(Date.parse(options.receivedAt)).toISOString();
  const time = correctTime(receivedAtIso, message.sentAt, message.timestamp);
  const pkey = partitionKey(options.partitionSecret, message);

  const eventType =
    message.type === "track"
      ? options.planned !== undefined
        ? typeFor({
            call: "track",
            typePrefix: options.typePrefix,
            planned: true,
            slug: options.planned.slug,
            major: options.planned.major,
          })
        : typeFor({ call: "track", typePrefix: options.typePrefix, planned: false })
      : typeFor({
          call: message.type,
          typePrefix: options.typePrefix,
          major: options.coreMajor ?? 1,
        });

  const keepIp = options.keepIp ?? false;
  const rawContext = message.context;
  const trace = resolveTraceContext({
    headerTraceparent: options.headerTraceparent,
    headerTracestate: options.headerTracestate,
    bodyTraceparent: rawContext?.traceparent,
    bodyTracestate: rawContext?.tracestate,
  });

  const sessionId =
    typeof rawContext?.sessionId === "string" && rawContext.sessionId.length > 0
      ? rawContext.sessionId
      : undefined;

  const data = copyFields(message, NOT_IN_DATA, keepIp);

  if (message.timestamp !== undefined) {
    data.originalTimestamp = message.timestamp;
  }
  data.receivedAt = receivedAtIso;

  const ceInput: Record<string, unknown> = {
    specversion: "1.0",
    id,
    source: `urn:oae:${options.sourceId}`,
    type: eventType,
    time,
    datacontenttype: "application/json",
    partitionkey: pkey,
    data,
  };

  if (
    options.dataschema !== undefined &&
    (message.type !== "track" || options.planned !== undefined)
  ) {
    ceInput.dataschema = options.dataschema;
  }
  if (message.type === "track" && message.event !== undefined) {
    ceInput.eventname = message.event;
  }
  if (sessionId !== undefined) {
    ceInput.sessionid = sessionId;
  }
  if (trace.traceparent !== undefined) {
    ceInput.traceparent = trace.traceparent;
  }
  if (trace.tracestate !== undefined) {
    ceInput.tracestate = trace.tracestate;
  }

  const ce = new CloudEvent(ceInput, true);
  // `ce.toJSON()` validates and returns a plain CloudEvents 1.0 object; strip undefined keys
  // (e.g. `subject: undefined`) and restore lossless `data`.
  const rawJson = ce.toJSON() as unknown as Record<string, unknown>;
  const json: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawJson)) {
    if (v !== undefined) {
      json[k] = v;
    }
  }
  json.data = data;
  return json as unknown as OaeCloudEvent;
}

/**
 * Only a track event has `eventname`. The `type` alone is ambiguous: an event may be named "Page",
 * and a type prefix may end in `.track`.
 */
function callTypeOf(event: OaeCloudEvent): CoreCallType {
  if (event.eventname !== undefined) return "track";
  // `{typePrefix}.{call}.v{major}`
  const call = event.type.split(".").at(-2);
  if (call !== undefined && call !== "track" && CORE_CALLS.has(call)) {
    return call as CoreCallType;
  }
  throw new RangeError(`Cannot determine OAE call type from CloudEvent type: ${event.type}`);
}

/**
 * Inverse mapping from a CloudEvents 1.0 object back to an OAE ingest message.
 */
export function toIngest(event: OaeCloudEvent): IngestMessage {
  const data = Object.entries(event.data)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key === "originalTimestamp" ? "timestamp" : key, cloneLossless(value)]);
  const out = Object.fromEntries([["type", callTypeOf(event)], ["messageId", event.id], ...data]);

  return out as unknown as IngestMessage;
}

/**
 * Canonical form of an ingest message for the round-trip property (`CE-round-trip`):
 * removes `writeKey`, `originalTimestamp`, `context.ip` (unless `keepIp`),
 * `context.traceparent` and `context.tracestate`, and adds `receivedAt`.
 */
export function canonicalizeIngest(
  message: IngestMessage,
  options: {
    readonly receivedAt: string;
    readonly keepIp?: boolean;
    readonly generatedId?: string;
  },
): IngestMessage {
  const out = copyFields(
    message,
    new Set(["writeKey", "originalTimestamp"]),
    options.keepIp ?? false,
  );

  if ((out.messageId === undefined || out.messageId === "") && options.generatedId !== undefined) {
    out.messageId = options.generatedId;
  }
  out.receivedAt = new Date(Date.parse(options.receivedAt)).toISOString();
  return out as unknown as IngestMessage;
}
