import { createConnection } from "node:net";
import { stringifyJsonLossless, type OaeCloudEvent } from "@openanalyticsevents/server-core";
import type { Sink } from "../types.ts";

export type HttpSinkContentMode = "binary" | "structured";

export interface HttpSinkOptions {
  readonly name: string;
  readonly url: string;
  readonly required?: boolean;
  readonly deadLetter?: boolean;
  readonly contentMode?: HttpSinkContentMode;
  /** Limit for one HTTP request to the sink (default 5000 ms). */
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
}

export const DEFAULT_HTTP_SINK_TIMEOUT_MS = 5_000;

function encodeCeHeader(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code < 0x21 || code > 0x7e || ch === "%" || ch === '"') {
      // A lone surrogate becomes U+FFFD: encodeURIComponent would throw on it.
      out += encodeURIComponent(Buffer.from(ch, "utf8").toString("utf8"));
    } else {
      out += ch;
    }
  }
  return out;
}

function buildBinaryHeaders(
  event: OaeCloudEvent,
  extraHeaders?: Readonly<Record<string, string>>,
): Record<string, string> {
  const headers: Record<string, string> = { ...extraHeaders };
  for (const [key, value] of Object.entries(event)) {
    if (key === "data" || key === "datacontenttype" || value === undefined) continue;
    headers[`ce-${key}`] = encodeCeHeader(String(value));
  }
  headers["Content-Type"] = event.datacontenttype ?? "application/json";
  return headers;
}

/**
 * CloudEvents HTTP sink supporting binary content mode (default, `ce-*` headers with JSON `data`
 * body) and structured content mode (`application/cloudevents+json` for 1 event,
 * `application/cloudevents-batch+json` for multiple events).
 */
export function createHttpSink(options: HttpSinkOptions): Sink {
  const parsedUrl = new URL(options.url);
  const defaultPort = parsedUrl.protocol === "https:" ? 443 : 80;
  const port = parsedUrl.port ? Number(parsedUrl.port) : defaultPort;
  const host = parsedUrl.hostname;
  const contentMode: HttpSinkContentMode = options.contentMode ?? "binary";

  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_SINK_TIMEOUT_MS;

  async function post(
    headers: Record<string, string>,
    body: string,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await fetch(options.url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    // Release the connection; the body is not used.
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(`HTTP sink "${options.name}" failed with status ${response.status}`);
    }
  }

  return {
    name: options.name,
    required: options.required ?? true,
    deadLetter: options.deadLetter ?? false,
    async publish(events: readonly OaeCloudEvent[], signal: AbortSignal): Promise<void> {
      if (events.length === 0) return;

      if (contentMode === "binary") {
        for (const event of events) {
          await post(
            buildBinaryHeaders(event, options.headers),
            stringifyJsonLossless(event.data),
            signal,
          );
        }
        return;
      }

      const isBatch = events.length > 1;
      const contentType = isBatch
        ? "application/cloudevents-batch+json"
        : "application/cloudevents+json";
      const body = isBatch ? stringifyJsonLossless(events) : stringifyJsonLossless(events[0]);

      await post(
        {
          ...options.headers,
          "Content-Type": contentType,
        },
        body,
        signal,
      );
    },
    async checkReady(signal: AbortSignal): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        const socket = createConnection({ host, port });
        const onAbort = () => {
          socket.destroy();
          reject(new Error(`HTTP sink "${options.name}" readiness check aborted`));
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        socket.once("connect", () => {
          signal.removeEventListener("abort", onAbort);
          socket.destroy();
          resolve();
        });
        socket.once("error", (err) => {
          signal.removeEventListener("abort", onAbort);
          socket.destroy();
          reject(err);
        });
      });
    },
    close(): Promise<void> {
      return Promise.resolve();
    },
  };
}
