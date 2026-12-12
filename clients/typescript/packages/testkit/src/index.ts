import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  compileSchema,
  ingestSchemas,
  isObject,
  validate,
  object,
  type Json,
  type JsonObject,
} from "@openanalyticsevents/spec";
import { batchItemBytes } from "./batch-bytes.ts";

export { parseExact } from "./exact-json.ts";
export {
  loadMessageCases,
  loadReceiverCases,
  loadReceiverConfig,
  runReceiverCase,
  runReceiverMessageCase,
  runReceiverMessageCases,
  runReceiverTck,
  startSinkServer,
  type ReceiverCase,
  type ReceiverCaseResult,
  type ReceiverMessageCase,
  type ReceiverTckConfig,
  type ReceiverTckReport,
  type ReceiverTimeCheck,
  type SinkServer,
} from "./receiver-tck.ts";

const calls = new Set(["identify", "track", "page", "screen", "group", "alias"]);
const batchSchema = object(ingestSchemas().get("batch.schema.json")!);
const { batch, ...shared } = object(batchSchema.properties!);
const batchShape = { ...object(batch!) };
delete batchShape.items;
// Check the envelope separately so invalid items can be reported by index.
const batchEnvelope = compileSchema({
  type: batchSchema.type,
  required: batchSchema.required,
  properties: { ...shared, batch: batchShape },
});

interface TestResponse {
  status: number;
  headers?: Record<string, string>;
  body?: Json;
}

export type Fault = { error: "network" } | TestResponse;

export interface EndpointOptions {
  writeKey?: string;
  port?: number;
  maxRequestBytes?: number;
  maxMessageBytes?: number;
  faults?: readonly Fault[];
  /** Called for each accepted message, in arrival order. */
  onAccept?: (message: JsonObject) => void;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Readonly<IncomingMessage["headers"]>;
  body: string;
  byteLength: number;
}

// A test tool on loopback: a page on any origin may send, and may read Retry-After.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Retry-After",
};

function reply(
  res: ServerResponse,
  status: number,
  body?: Json,
  headers: Record<string, string> = {},
) {
  const contentType =
    status === 400 || status === 422 ? "application/problem+json" : "application/json";
  res.writeHead(status, {
    ...cors,
    ...(body === undefined ? {} : { "Content-Type": contentType }),
    ...headers,
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

function withBatchDefaults(item: Json, body: JsonObject): Json {
  if (!isObject(item)) return item;
  const message = { ...item };
  for (const key of ["sentAt", "context"]) {
    if (!Object.hasOwn(message, key) && Object.hasOwn(body, key)) message[key] = body[key]!;
  }
  return message;
}

/** The checking receiver, also usable directly from an injected test transport. */
export function createTestReceiver(options: Omit<EndpointOptions, "port"> = {}) {
  const {
    writeKey = "tck_write_key",
    maxRequestBytes = 512_000,
    maxMessageBytes = 32_768,
  } = options;
  const expectedBasic = `Basic ${Buffer.from(`${writeKey}:`).toString("base64")}`;
  const faults = [...(options.faults ?? [])];
  const requests: RecordedRequest[] = [];
  const messages: JsonObject[] = [];

  function accept(accepted: JsonObject[], result: Json): Fault {
    const fault = faults.shift();
    if (fault) return fault;
    messages.push(...accepted);
    accepted.forEach((message) => options.onAccept?.(message));
    return { status: 200, body: result };
  }

  function receive(request: RecordedRequest): Fault {
    requests.push(request);
    const call = request.path.slice("/v1/".length);
    if (!request.path.startsWith("/v1/") || (call !== "batch" && !calls.has(call)))
      return { status: 404 };
    if (request.method !== "POST") return { status: 405, headers: { Allow: "POST" } };
    if (
      request.byteLength > maxRequestBytes ||
      (call !== "batch" && request.byteLength > maxMessageBytes)
    )
      return { status: 413 };
    const contentType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json" && contentType !== "text/plain") return { status: 415 };

    let body: Json;
    try {
      body = JSON.parse(request.body) as Json;
    } catch {
      return { status: 400, body: { title: "Malformed JSON", status: 400 } };
    }
    const auth = request.headers.authorization;
    const hasBodyKey = isObject(body) && Object.hasOwn(body, "writeKey");
    if (
      auth === undefined
        ? !isObject(body) || body.writeKey !== writeKey
        : auth !== expectedBasic || hasBodyKey
    )
      return { status: 401 };

    if (call !== "batch") {
      const message =
        isObject(body) && !Object.hasOwn(body, "type") ? { ...body, type: call } : body;
      const errors = validate(`${call}.schema.json`, message);
      if (errors.length > 0)
        return {
          status: 422,
          body: {
            title: "Invalid message",
            status: 422,
            errors: errors.map((error) => ({ ...error })),
          },
        };
      const accepted = { ...object(message) };
      delete accepted.writeKey;
      return accept([accepted], { success: true });
    }

    if (!batchEnvelope(body)) {
      const errors = validate("batch.schema.json", body);
      return {
        status: 400,
        body: {
          title: "Invalid batch",
          status: 400,
          errors: errors.map((error) => ({ ...error })),
        },
      };
    }
    const envelope = object(body);
    const items = envelope.batch as Json[];
    if (batchItemBytes(request.body).some((bytes) => bytes > maxMessageBytes))
      return { status: 413 };
    const accepted: JsonObject[] = [];
    const rejected: JsonObject[] = [];
    for (const [index, item] of items.entries()) {
      const message = withBatchDefaults(item, envelope);
      if (
        !isObject(message) ||
        typeof message.type !== "string" ||
        !calls.has(message.type) ||
        validate(`${message.type}.schema.json`, message).length > 0
      ) {
        rejected.push({ index, code: "schema_violation" });
      } else {
        const fields = { ...message };
        delete fields.writeKey;
        accepted.push(fields);
      }
    }
    return accept(accepted, rejected.length ? { success: true, rejected } : { success: true });
  }

  return {
    receive,
    requests: requests as readonly RecordedRequest[],
    messages: messages as readonly JsonObject[],
  };
}

/** Start an in-memory test receiver on IPv4 loopback. Call close() when the test ends. */
export async function startTestEndpoint(options: EndpointOptions = {}) {
  const { port = 0, maxRequestBytes = 512_000 } = options;
  const receiver = createTestReceiver(options);
  const server = createServer((req, res) => {
    // A CORS preflight carries no message, so it is answered here and not recorded.
    if (req.method === "OPTIONS" && req.url?.startsWith("/v1/")) {
      reply(res, 204, undefined, {
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] ?? "",
      });
      return;
    }
    let byteLength = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      byteLength += chunk.length;
      if (byteLength <= maxRequestBytes) chunks.push(chunk);
    });
    req.on("end", () => {
      const request = {
        method: req.method ?? "",
        path: (req.url ?? "").split("?")[0]!,
        headers: req.headers,
        body: byteLength > maxRequestBytes ? "" : Buffer.concat(chunks).toString("utf8"),
        byteLength,
      };
      const response = receiver.receive(request);
      if ("error" in response) res.destroy();
      else reply(res, response.status, response.body, response.headers);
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
  if (!address || typeof address === "string") throw new Error("Expected a TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests: receiver.requests,
    messages: receiver.messages,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
