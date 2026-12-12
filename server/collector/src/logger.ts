import pino, { type Logger } from "pino";
import type { CollectorAppOptions } from "./types.ts";

export type CollectorLogger = Logger;

export function stripQuery(url: string): string {
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

export function createCollectorLogger(loggerOpt: CollectorAppOptions["logger"]): CollectorLogger {
  if (loggerOpt === false || loggerOpt === undefined) {
    return pino({ enabled: false });
  }

  const options: pino.LoggerOptions = {
    level: typeof loggerOpt === "object" ? (loggerOpt.level ?? "info") : "info",
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.body",
        "data",
        "*.data",
        "writeKey",
        "*.writeKey",
        "userId",
        "*.userId",
        "anonymousId",
        "*.anonymousId",
        "groupId",
        "*.groupId",
      ],
      remove: true,
    },
    serializers: {
      req(req: { method?: string; url?: string }) {
        return {
          method: req.method,
          url: typeof req.url === "string" ? stripQuery(req.url) : undefined,
        };
      },
      res(res: { statusCode?: number }) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  };

  if (typeof loggerOpt === "object") {
    return pino(options, loggerOpt.stream);
  }
  return pino(options);
}
