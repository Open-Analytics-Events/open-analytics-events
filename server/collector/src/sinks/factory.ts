import type { Sink, SinkConfig } from "../types.ts";
import { createHttpSink, type HttpSinkContentMode } from "./http.ts";
import { createNdjsonSink } from "./ndjson.ts";

export function buildSinksFromConfig(configs: readonly SinkConfig[]): Sink[] {
  const sinks: Sink[] = [];
  for (const cfg of configs) {
    if (cfg.type === "ndjson") {
      const pathRaw = cfg.options.path;
      if (pathRaw !== undefined && typeof pathRaw !== "string") {
        throw new Error(`sink "${cfg.name}": options.path must be a string`);
      }
      const path = pathRaw ?? "stdout";
      sinks.push(
        createNdjsonSink({
          name: cfg.name,
          path,
          required: cfg.required,
          deadLetter: cfg.deadLetter,
        }),
      );
    } else if (cfg.type === "http") {
      const url = cfg.options.url;
      if (typeof url !== "string" || url.length === 0) {
        throw new Error(`sink "${cfg.name}": options.url must be a non-empty string`);
      }
      const modeRaw = cfg.options.content_mode ?? cfg.options.contentMode;
      let contentMode: HttpSinkContentMode | undefined;
      if (modeRaw !== undefined) {
        if (modeRaw !== "binary" && modeRaw !== "structured") {
          throw new Error(`sink "${cfg.name}": content_mode must be "binary" or "structured"`);
        }
        contentMode = modeRaw;
      }
      const headersRaw = cfg.options.headers;
      let headers: Record<string, string> | undefined;
      if (headersRaw !== undefined && typeof headersRaw === "object" && headersRaw !== null) {
        headers = {};
        for (const [k, v] of Object.entries(headersRaw)) {
          headers[k] = String(v);
        }
      }
      const timeoutMs = cfg.options.timeout_ms;
      if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && (timeoutMs as number) > 0)) {
        throw new Error(`sink "${cfg.name}": timeout_ms must be a positive integer`);
      }
      sinks.push(
        createHttpSink({
          name: cfg.name,
          url,
          required: cfg.required,
          deadLetter: cfg.deadLetter,
          ...(contentMode !== undefined ? { contentMode } : {}),
          ...(headers !== undefined ? { headers } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs: timeoutMs as number } : {}),
        }),
      );
    } else {
      throw new Error(`sink "${cfg.name}": unsupported sink type "${cfg.type}"`);
    }
  }
  return sinks;
}
