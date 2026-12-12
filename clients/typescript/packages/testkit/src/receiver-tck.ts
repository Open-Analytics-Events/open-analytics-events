import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compileSchema,
  isObject,
  jsonDir,
  MESSAGES,
  object,
  readJson,
  TCK,
  type Json,
  type JsonObject,
} from "@openanalyticsevents/spec";
import { exactNumber, parseExact } from "./exact-json.ts";

const RECEIVER_DIR = join(TCK, "receiver");
const RECEIVER_CASES_DIR = join(RECEIVER_DIR, "cases");
const UTC_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const validateCloudEvent = compileSchema(
  readJson(join(RECEIVER_DIR, "cloudevent.schema.json")) as unknown as Parameters<
    typeof compileSchema
  >[0],
);

export interface ReceiverTckConfig {
  sourceId: string;
  writeKey: string;
  partitionSecret: string;
  typePrefix: string;
  schemaBaseUri: string;
  registryDir: string;
}

export interface ReceiverTimeCheck {
  eventIndex: number;
  relation: "offset" | "equals_received_at";
  offsetMs?: number;
}

export interface ReceiverCase {
  id: string;
  title: string;
  profile: "core" | "privacy" | "telemetry";
  rules: string[];
  request: {
    method: "POST" | "OPTIONS";
    path: string;
    auth?: "basic" | "body" | "none";
    headers?: Record<string, string>;
    body?: Json;
  };
  expect: {
    status: number;
    body?: Json;
    events: JsonObject[];
    timeChecks?: ReceiverTimeCheck[];
  };
}

export interface ReceiverCaseResult {
  id: string;
  passed: boolean;
  diffs: string[];
}

export interface ReceiverTckReport {
  tckVersion: string;
  passed: boolean;
  results: ReceiverCaseResult[];
}

export interface SinkServer {
  readonly url: string;
  readonly events: readonly JsonObject[];
  /** Deliveries the sink refused: not structured or binary mode, or not a CloudEvent object. */
  readonly problems: readonly string[];
  clear(): void;
  close(): Promise<void>;
}

const STRUCTURED = "application/cloudevents+json";
const STRUCTURED_BATCH = "application/cloudevents-batch+json";

function decodeCeHeader(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Starts a local HTTP sink that records every CloudEvent POSTed to it. It accepts both structured
 * content mode (one event or a batch) and binary content mode (`ce-*` headers with JSON `data` body).
 * Give a port to know the URL before the receiver starts.
 */
export async function startSinkServer(port = 0): Promise<SinkServer> {
  const received: JsonObject[] = [];
  const problems: string[] = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const refuse = (status: number, problem: string) => {
        problems.push(problem);
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: problem }));
      };
      const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (type === STRUCTURED || type === STRUCTURED_BATCH) {
        let parsed: Json;
        try {
          parsed = parseExact(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return refuse(400, "body is not JSON");
        }
        const items = type === STRUCTURED_BATCH ? parsed : [parsed];
        if (!Array.isArray(items) || !items.every(isObject)) {
          return refuse(400, `body does not match ${type}`);
        }
        received.push(...(items as JsonObject[]));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.headers["ce-specversion"] !== undefined) {
        const event: Record<string, Json> = {};
        for (const [headerName, headerValue] of Object.entries(req.headers)) {
          if (!headerName.startsWith("ce-") || headerValue === undefined) continue;
          const attr = headerName.slice(3);
          const raw = Array.isArray(headerValue) ? headerValue.join(", ") : headerValue;
          event[attr] = decodeCeHeader(raw);
        }
        if (type) {
          event.datacontenttype = type;
        }
        const bodyText = Buffer.concat(chunks).toString("utf8");
        if (bodyText.length > 0) {
          try {
            event.data = parseExact(bodyText);
          } catch {
            return refuse(400, "binary mode body is not JSON");
          }
        }
        received.push(event as JsonObject);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      return refuse(415, `content type ${type ?? "(none)"} is not structured or binary mode`);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Sink server did not bind to an IP port");
  }

  return {
    url: `http://127.0.0.1:${address.port}/events`,
    events: received,
    problems,
    clear() {
      received.length = 0;
      problems.length = 0;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}

export function loadReceiverConfig(): ReceiverTckConfig {
  return readJson(join(RECEIVER_DIR, "config.json")) as unknown as ReceiverTckConfig;
}

export function loadReceiverCases(
  profiles: readonly ReceiverCase["profile"][] = ["core"],
): ReceiverCase[] {
  const allowed = new Set(profiles);
  return jsonDir(RECEIVER_CASES_DIR)
    .map(([name]) => {
      // Read again, so that a case can hold numbers a double cannot.
      const text = readFileSync(join(RECEIVER_CASES_DIR, `${name}.json`), "utf8");
      return parseExact(text) as unknown as ReceiverCase;
    })
    .filter((c) => allowed.has(c.profile));
}

function diffJson(actual: unknown, expected: unknown, path: string, diffs: string[]): void {
  if (Object.is(actual, expected)) return;
  const exactActual = exactNumber(actual);
  const exactExpected = exactNumber(expected);
  if (exactActual !== undefined || exactExpected !== undefined) {
    if (exactActual !== exactExpected) {
      diffs.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    return;
  }
  if (actual === null || expected === null || typeof actual !== typeof expected) {
    diffs.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      diffs.push(`${path}: expected array, got ${typeof actual}`);
      return;
    }
    if (actual.length !== expected.length) {
      diffs.push(`${path}.length: expected ${expected.length}, got ${actual.length}`);
    }
    const len = Math.min(actual.length, expected.length);
    for (let i = 0; i < len; i++) {
      diffJson(actual[i], expected[i], `${path}[${i}]`, diffs);
    }
    return;
  }
  if (typeof expected === "object") {
    if (typeof actual !== "object" || Array.isArray(actual)) {
      diffs.push(`${path}: expected object, got ${JSON.stringify(actual)}`);
      return;
    }
    const aObj = actual as Record<string, unknown>;
    const eObj = expected as Record<string, unknown>;
    const keys = new Set([...Object.keys(aObj), ...Object.keys(eObj)]);
    for (const key of [...keys].sort()) {
      const childPath = path ? `${path}.${key}` : key;
      if (!Object.hasOwn(eObj, key)) {
        diffs.push(`${childPath}: unexpected key with value ${JSON.stringify(aObj[key])}`);
      } else if (!Object.hasOwn(aObj, key)) {
        diffs.push(`${childPath}: missing key (expected ${JSON.stringify(eObj[key])})`);
      } else {
        diffJson(aObj[key], eObj[key], childPath, diffs);
      }
    }
    return;
  }
  diffs.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function stripClockFields(event: JsonObject): JsonObject {
  const copy: JsonObject = { ...event };
  delete copy.time;
  if (isObject(copy.data)) {
    const dataCopy: JsonObject = { ...copy.data };
    delete dataCopy.receivedAt;
    copy.data = dataCopy;
  }
  return copy;
}

/** Runs a single receiver TCK case over HTTP against `receiverUrl` and `sink`. */
export async function runReceiverCase(
  receiverUrl: string,
  sink: SinkServer,
  testCase: ReceiverCase,
  config: ReceiverTckConfig = loadReceiverConfig(),
  timeoutMs = 10_000,
): Promise<ReceiverCaseResult> {
  const diffs: string[] = [];
  sink.clear();

  const auth = testCase.request.auth ?? "basic";
  const headers: Record<string, string> = { ...(testCase.request.headers ?? {}) };
  if (auth === "basic") {
    headers["authorization"] = `Basic ${Buffer.from(`${config.writeKey}:`).toString("base64")}`;
  }

  let bodyPayload: string | undefined;
  if (testCase.request.body !== undefined) {
    if (auth === "body" && isObject(testCase.request.body)) {
      bodyPayload = JSON.stringify({ writeKey: config.writeKey, ...testCase.request.body });
    } else {
      bodyPayload =
        typeof testCase.request.body === "string"
          ? testCase.request.body
          : JSON.stringify(testCase.request.body);
    }
  }

  const url = `${receiverUrl.replace(/\/$/, "")}${testCase.request.path}`;
  const beforeMs = Date.now();
  let status: number;
  let text: string;
  try {
    const response = await fetch(url, {
      method: testCase.request.method,
      headers,
      body: bodyPayload,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { id: testCase.id, passed: false, diffs: [`request: no response (${reason})`] };
  }
  const afterMs = Date.now();

  if (status !== testCase.expect.status) {
    diffs.push(`response.status: expected ${testCase.expect.status}, got ${status}`);
  }

  if (testCase.expect.body !== undefined) {
    try {
      diffJson(parseExact(text), testCase.expect.body, "response.body", diffs);
    } catch {
      diffs.push(`response.body: expected JSON, got ${JSON.stringify(text)}`);
    }
  }

  for (const problem of sink.problems) diffs.push(`sink: ${problem}`);
  const actualEvents = sink.events;
  const expectedEvents = testCase.expect.events;
  if (actualEvents.length !== expectedEvents.length) {
    diffs.push(`events.length: expected ${expectedEvents.length}, got ${actualEvents.length}`);
  }

  const timeChecks = new Map(
    (testCase.expect.timeChecks ?? []).map((check) => [check.eventIndex, check]),
  );

  const count = Math.min(actualEvents.length, expectedEvents.length);
  for (let i = 0; i < count; i++) {
    const actual = actualEvents[i]!;
    const expected = expectedEvents[i]!;
    const prefix = `event[${i}]`;

    if (!validateCloudEvent(actual)) {
      diffs.push(`${prefix}: invalid CloudEvent (${JSON.stringify(validateCloudEvent.errors)})`);
    }

    diffJson(stripClockFields(actual), stripClockFields(expected), prefix, diffs);

    // Check clock-dependent fields by relation.
    const actualTime = actual.time;
    const actualReceivedAt = isObject(actual.data) ? actual.data.receivedAt : undefined;

    if (typeof actualTime !== "string" || !UTC_MS_RE.test(actualTime)) {
      diffs.push(
        `${prefix}.time: expected RFC 3339 UTC ms timestamp, got ${JSON.stringify(actualTime)}`,
      );
    }
    if (typeof actualReceivedAt !== "string" || !UTC_MS_RE.test(actualReceivedAt)) {
      diffs.push(
        `${prefix}.data.receivedAt: expected RFC 3339 UTC ms timestamp, got ${JSON.stringify(actualReceivedAt)}`,
      );
    }

    if (typeof actualTime === "string" && typeof actualReceivedAt === "string") {
      const timeMs = Date.parse(actualTime);
      const receivedAtMs = Date.parse(actualReceivedAt);
      if (receivedAtMs < beforeMs - 1000 || receivedAtMs > afterMs + 1000) {
        diffs.push(
          `${prefix}.data.receivedAt: ${actualReceivedAt} outside request window [${new Date(beforeMs).toISOString()}, ${new Date(afterMs).toISOString()}]`,
        );
      }
      if (timeMs > receivedAtMs) {
        diffs.push(`${prefix}.time: ${actualTime} is later than receivedAt ${actualReceivedAt}`);
      }
      const check = timeChecks.get(i);
      if (check) {
        if (check.relation === "equals_received_at" && timeMs !== receivedAtMs) {
          diffs.push(
            `${prefix}.time: expected to equal receivedAt (${actualReceivedAt}), got ${actualTime}`,
          );
        } else if (check.relation === "offset") {
          const actualOffset = receivedAtMs - timeMs;
          if (actualOffset !== check.offsetMs) {
            diffs.push(
              `${prefix}.time: expected receivedAt - time to be ${check.offsetMs}ms, got ${actualOffset}ms`,
            );
          }
        }
      }
    }
  }

  return { id: testCase.id, passed: diffs.length === 0, diffs };
}

export interface ReceiverMessageCase {
  id: string;
  title: string;
  schema: "identify" | "track" | "page" | "screen" | "group" | "alias" | "batch";
  valid: boolean;
  message: JsonObject;
  reason?: {
    rule: string;
    pointer: string;
  };
}

export function loadMessageCases(): ReceiverMessageCase[] {
  return jsonDir(MESSAGES).map(([, value]) => value as unknown as ReceiverMessageCase);
}

/**
 * Sends one message TCK case to a running receiver:
 * - valid cases must be accepted (200 with no `rejected[]`);
 * - invalid cases must be rejected (400, 422, or 200 with non-empty `rejected[]` for batches).
 */
export async function runReceiverMessageCase(
  receiverUrl: string,
  testCase: ReceiverMessageCase,
  config: ReceiverTckConfig,
): Promise<ReceiverCaseResult> {
  const diffs: string[] = [];
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const payloadObj: JsonObject = { ...testCase.message };

  if (typeof payloadObj.writeKey === "string") {
    payloadObj.writeKey = config.writeKey;
  } else {
    headers.Authorization = `Basic ${Buffer.from(`${config.writeKey}:`, "utf8").toString("base64")}`;
  }

  let endpoint = `/v1/${testCase.schema}`;
  let wireBody: JsonObject = payloadObj;
  // On a single-call endpoint, `type` is implied by the path; test missing `type` via `/v1/batch`.
  if (!testCase.valid && testCase.schema !== "batch" && !Object.hasOwn(payloadObj, "type")) {
    endpoint = "/v1/batch";
    wireBody = { batch: [payloadObj] };
  }

  let status: number;
  let text: string;
  try {
    const response = await fetch(`${receiverUrl.replace(/\/$/, "")}${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(wireBody),
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    return {
      id: testCase.id,
      passed: false,
      diffs: [`request failed: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  let parsedBody: Json | undefined;
  try {
    parsedBody = parseExact(text);
  } catch {
    parsedBody = undefined;
  }

  const rejected =
    isObject(parsedBody) && Array.isArray(parsedBody.rejected) ? parsedBody.rejected : [];

  if (testCase.valid) {
    if (status !== 200) {
      diffs.push(`expected 200 for valid message, got ${status}: ${text}`);
    } else if (rejected.length > 0) {
      diffs.push(`expected no rejected items for valid message, got ${JSON.stringify(rejected)}`);
    }
  } else {
    const acceptedInBatch = endpoint === "/v1/batch" && status === 200 && rejected.length > 0;
    const rejectedHttp = status === 400 || status === 422;
    if (!rejectedHttp && !acceptedInBatch) {
      diffs.push(
        `expected rejection (400, 422, or non-empty rejected[]), got status ${status} body ${text}`,
      );
    }
  }

  return { id: testCase.id, passed: diffs.length === 0, diffs };
}

/** Runs all message TCK cases against a running receiver. */
export async function runReceiverMessageCases(options: {
  receiverUrl: string;
  config?: ReceiverTckConfig;
}): Promise<ReceiverTckReport> {
  const tckVersion = String(object(readJson(join(TCK, "tck.json"))).tckVersion);
  const config = options.config ?? loadReceiverConfig();
  const cases = loadMessageCases();
  const results: ReceiverCaseResult[] = [];
  for (const testCase of cases) {
    results.push(await runReceiverMessageCase(options.receiverUrl, testCase, config));
  }
  return {
    tckVersion,
    passed: results.length > 0 && results.every((r) => r.passed),
    results,
  };
}

/** Runs all receiver TCK cases for the requested profiles against a running receiver. */
export async function runReceiverTck(options: {
  receiverUrl: string;
  sink: SinkServer;
  profiles?: readonly ReceiverCase["profile"][];
  config?: ReceiverTckConfig;
  includeMessageCases?: boolean;
}): Promise<ReceiverTckReport> {
  const tckVersion = String(object(readJson(join(TCK, "tck.json"))).tckVersion);
  const config = options.config ?? loadReceiverConfig();
  const cases = loadReceiverCases(options.profiles ?? ["core"]);
  const results: ReceiverCaseResult[] = [];
  for (const testCase of cases) {
    results.push(await runReceiverCase(options.receiverUrl, options.sink, testCase, config));
  }
  if (options.includeMessageCases) {
    for (const msgCase of loadMessageCases()) {
      results.push(await runReceiverMessageCase(options.receiverUrl, msgCase, config));
    }
  }
  return {
    tckVersion,
    // A profile without cases proves nothing, so it does not pass.
    passed: results.length > 0 && results.every((r) => r.passed),
    results,
  };
}
