import type { IngestMessage } from "@openanalyticsevents/server-core";
import { v7 as uuidv7 } from "uuid";

export interface NormalizedMessage {
  readonly message: IngestMessage;
  readonly receivedAt: string;
  readonly generatedId: boolean;
}

/**
 * Stage 5: set `receivedAt`, generate a missing `messageId`, remove `writeKey`,
 * and remove `context.ip` unless `keepIp` is true.
 */
export function normalizeMessage(
  message: IngestMessage,
  options: {
    readonly receivedAt: string;
    readonly keepIp: boolean;
    readonly generateId?: () => string;
  },
): NormalizedMessage {
  const generatedId = message.messageId === undefined || message.messageId.length === 0;
  const messageId = generatedId ? (options.generateId?.() ?? uuidv7()) : message.messageId;

  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(message)) {
    if (key === "writeKey" || value === undefined) continue;
    if (
      key === "context" &&
      !options.keepIp &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const ctxEntries = Object.entries(value).filter(([k]) => k !== "ip");
      if (ctxEntries.length > 0 || Object.keys(value).length === 0) {
        next.context = Object.fromEntries(ctxEntries);
      }
      continue;
    }
    next[key] = value;
  }

  next.messageId = messageId;
  next.receivedAt = options.receivedAt;

  return {
    message: next as unknown as IngestMessage,
    receivedAt: options.receivedAt,
    generatedId,
  };
}
