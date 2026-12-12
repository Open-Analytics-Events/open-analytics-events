import { timingSafeEqual } from "node:crypto";
import type { SourceConfig } from "../types.ts";

export type AuthResult =
  | { readonly ok: true; readonly source: SourceConfig }
  | {
      readonly ok: false;
      readonly status: 401;
      readonly code: "unauthorized";
      readonly message: string;
    };

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) {
    // Still perform a dummy comparison to avoid leaking length via timing as much as possible.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Extracts the write key from HTTP Basic auth (username = writeKey, empty password)
 * or falls back to `body.writeKey` (spec P1, PLAN-12).
 */
export function extractWriteKey(
  authorizationHeader: string | undefined,
  body: Record<string, unknown>,
): string | undefined {
  if (typeof authorizationHeader === "string" && authorizationHeader.length > 0) {
    const match = /^Basic\s+(.+)$/i.exec(authorizationHeader.trim());
    if (!match) return undefined;
    const decoded = Buffer.from(match[1] ?? "", "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon === -1) return undefined;
    const username = decoded.slice(0, colon);
    const password = decoded.slice(colon + 1);
    if (password.length > 0 || username.length === 0) return undefined;
    return username;
  }

  if (typeof body.writeKey === "string" && body.writeKey.length > 0) {
    return body.writeKey;
  }

  return undefined;
}

/**
 * Stage 2: authenticate the write key in constant time and resolve its source.
 */
export function authenticateSource(
  authorizationHeader: string | undefined,
  body: Record<string, unknown>,
  sources: readonly SourceConfig[],
): AuthResult {
  const candidate = extractWriteKey(authorizationHeader, body);
  if (!candidate) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Missing or invalid write key",
    };
  }

  let matched: SourceConfig | undefined;
  for (const source of sources) {
    if (constantTimeEquals(candidate, source.writeKey)) {
      matched = source;
    }
  }

  if (!matched) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Unknown write key",
    };
  }

  return { ok: true, source: matched };
}
