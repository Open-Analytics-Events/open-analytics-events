import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { CollectorHandler, CollectorResponse, ListenOptions } from "../contract.ts";
import { payloadTooLargeResponse } from "../handler.ts";
import {
  DEFAULT_HEADERS_TIMEOUT_MS,
  DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
  DEFAULT_MAX_REQUEST_BYTES,
  DEFAULT_REQUEST_TIMEOUT_MS,
} from "../types.ts";

export interface NodeHttpAdapterOptions {
  readonly maxRequestBytes?: number;
  readonly headersTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly keepAliveTimeoutMs?: number;
}

export interface NodeHttpAdapter {
  readonly server: Server;
  listen(options?: ListenOptions): Promise<string>;
  close(): Promise<void>;
}

function normalizeHeaders(
  headers: IncomingMessage["headers"],
): Readonly<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.join(", ");
    }
  }
  return out;
}

function writeResponse(
  res: ServerResponse,
  response: CollectorResponse,
  closeConnection = false,
): void {
  const headers: Record<string, string> = { ...response.headers };
  if (closeConnection) {
    headers.connection = "close";
  }
  res.writeHead(response.status, headers);
  res.end(response.body);
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Payload Too Large");
  }
}

function readBodyWithCap(req: IncomingMessage, maxRequestBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onAborted);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.byteLength;
      if (totalBytes > maxRequestBytes) {
        settled = true;
        cleanup();
        req.pause();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, totalBytes));
    };

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAborted = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Request aborted"));
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });
}

export function createNodeHttpAdapter(
  handle: CollectorHandler,
  options: NodeHttpAdapterOptions = {},
): NodeHttpAdapter {
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const headersTimeoutMs = options.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const keepAliveTimeoutMs = options.keepAliveTimeoutMs ?? DEFAULT_KEEP_ALIVE_TIMEOUT_MS;
  const connectionsCheckingInterval = Math.max(
    10,
    Math.min(headersTimeoutMs, requestTimeoutMs, 30_000),
  );
  let closing = false;

  const server = createServer(
    {
      headersTimeout: headersTimeoutMs,
      requestTimeout: requestTimeoutMs,
      keepAliveTimeout: keepAliveTimeoutMs,
      connectionsCheckingInterval,
    },
    (req, res) => {
      void handleIncoming(req, res);
    },
  );
  server.headersTimeout = headersTimeoutMs;
  server.requestTimeout = requestTimeoutMs;
  server.keepAliveTimeout = keepAliveTimeoutMs;

  async function handleIncoming(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const contentLengthHeader = req.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxRequestBytes) {
        writeResponse(res, payloadTooLargeResponse(maxRequestBytes), true);
        res.once("finish", () => {
          req.socket.destroy();
        });
        return;
      }
    }

    let body: Buffer;
    try {
      body = await readBodyWithCap(req, maxRequestBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        writeResponse(res, payloadTooLargeResponse(maxRequestBytes), true);
        res.once("finish", () => {
          req.socket.destroy();
        });
        return;
      }
      if (!res.headersSent && !res.writableEnded) {
        res.statusCode = 400;
        res.end();
      }
      return;
    }

    try {
      const response = await handle({
        method: req.method ?? "GET",
        path: req.url ?? "/",
        headers: normalizeHeaders(req.headers),
        body,
        ...(req.socket.remoteAddress !== undefined
          ? { remoteAddress: req.socket.remoteAddress }
          : {}),
      });
      if (!res.writableEnded) {
        writeResponse(res, response, closing);
      }
    } catch {
      if (!res.headersSent && !res.writableEnded) {
        writeResponse(res, {
          status: 500,
          headers: { "content-type": "application/problem+json" },
          body: Buffer.from(
            JSON.stringify({
              type: "about:blank",
              title: "Internal Server Error",
              status: 500,
              code: "internal_error",
            }),
            "utf8",
          ),
        });
      }
    }
  }

  return {
    server,
    listen(listenOpts?: ListenOptions): Promise<string> {
      const host = listenOpts?.host ?? "127.0.0.1";
      const port = listenOpts?.port ?? 0;
      return new Promise<string>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          const addr = server.address();
          if (addr === null || typeof addr === "string") {
            resolve(addr ?? `http://${host}:${port}`);
            return;
          }
          const formattedHost = addr.address.includes(":") ? `[${addr.address}]` : addr.address;
          resolve(`http://${formattedHost}:${addr.port}`);
        });
      });
    },
    close(): Promise<void> {
      closing = true;
      if (!server.listening) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeIdleConnections();
      });
    },
  };
}
