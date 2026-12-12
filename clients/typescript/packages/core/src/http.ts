import { base64, utf8Length } from "./encoding.ts";
import type { SendResult, Transport } from "./transport.ts";
import type { Message } from "./types.ts";

export interface HttpRequest {
  method: "POST";
  path: string;
  headers: Record<string, string>;
  body: string;
}

export interface HttpResponse {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

/** Performs one request; a rejected promise is a network error. */
export type HttpSend = (request: HttpRequest) => Promise<HttpResponse>;

export interface HttpJsonOptions {
  writeKey: string;
  /** Where the write key goes: the Authorization header (default) or the body. */
  auth?: "basic" | "body";
  contentType?: "application/json" | "text/plain";
}

/** The HTTP/JSON binding: every message goes through /v1/batch. */
export class HttpJsonTransport implements Transport<HttpRequest> {
  private readonly options: HttpJsonOptions;
  private readonly http: HttpSend;

  constructor(options: HttpJsonOptions, http: HttpSend) {
    this.options = options;
    this.http = http;
  }

  sizeOf(message: Message): number {
    return utf8Length(JSON.stringify(message));
  }

  encode(messages: readonly Message[]): { payload: HttpRequest; bytes: number } {
    const { writeKey, auth = "basic", contentType = "application/json" } = this.options;
    const body = JSON.stringify({
      batch: messages,
      ...(auth === "body" ? { writeKey } : {}),
    });
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (auth === "basic") headers.Authorization = `Basic ${base64(`${writeKey}:`)}`;
    return {
      payload: { method: "POST", path: "/v1/batch", headers, body },
      bytes: utf8Length(body),
    };
  }

  async send(request: HttpRequest): Promise<SendResult> {
    return outcome(await this.http(request));
  }
}

const RETRY_AFTER = new Set([408, 429, 503]);

function outcome({ status, headers = {}, body }: HttpResponse): SendResult {
  const detail = `HTTP ${status}`;
  if (status >= 200 && status < 300) {
    const rejected = rejectedIndexes(body);
    return rejected.length ? { kind: "accepted", rejected, detail } : { kind: "accepted", detail };
  }
  if (status === 408 || status === 429 || status >= 500) {
    const header = RETRY_AFTER.has(status) ? find(headers, "retry-after") : undefined;
    return { kind: "retry", detail, ...retryAfter(header) };
  }
  const code = status === 400 || status === 422 ? "rejected" : "failed";
  return { kind: "refused", code, detail };
}

function find(headers: Record<string, string>, name: string): string | undefined {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

/** Delay-seconds or an HTTP-date; anything else is ignored. */
function retryAfter(header: string | undefined): { afterMs?: number; atMs?: number } {
  const value = header?.trim() ?? "";
  if (/^\d+$/.test(value)) return { afterMs: Number(value) * 1000 };
  const atMs = /^[A-Z][a-z]{2},? /.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(atMs) ? {} : { atMs };
}

function rejectedIndexes(body: unknown): number[] {
  const parsed = typeof body === "string" ? parse(body) : body;
  const rejected = (parsed as { rejected?: unknown } | null | undefined)?.rejected;
  if (!Array.isArray(rejected)) return [];
  return rejected.flatMap((entry) => {
    const index = (entry as { index?: unknown } | null)?.index;
    return typeof index === "number" ? [index] : [];
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
