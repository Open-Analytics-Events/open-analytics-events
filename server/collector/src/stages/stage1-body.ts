import { parseJsonLossless } from "@openanalyticsevents/server-core";

export type BodyParseResult =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly status: 400 | 413;
      readonly code: string;
      readonly message: string;
    };

const ALLOWED_MEDIA_TYPES = new Set(["application/json", "text/plain"]);

export function isAcceptedContentType(contentType: string | undefined): boolean {
  if (!contentType) return true;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mediaType === "" || ALLOWED_MEDIA_TYPES.has(mediaType);
}

/**
 * Stage 1: enforce size limits and parse JSON losslessly.
 * For single-call endpoints `isBatch` is false, so the body must fit `maxMessageBytes`.
 * For `/v1/batch`, `isBatch` is true, so the whole body must fit `maxRequestBytes`.
 */
export function parseIngestBody(
  rawBody: Buffer,
  options: {
    readonly isBatch: boolean;
    readonly maxMessageBytes: number;
    readonly maxRequestBytes: number;
  },
): BodyParseResult {
  const limit = options.isBatch ? options.maxRequestBytes : options.maxMessageBytes;
  if (rawBody.byteLength > limit) {
    return {
      ok: false,
      status: 413,
      code: "payload_too_large",
      message: `Request body exceeds limit of ${limit} bytes`,
    };
  }

  let parsed: unknown;
  try {
    parsed = parseJsonLossless(rawBody.toString("utf8"));
  } catch {
    return {
      ok: false,
      status: 400,
      code: "invalid_json",
      message: "Request body is not valid JSON",
    };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_body",
      message: "Request body must be a JSON object",
    };
  }

  return { ok: true, body: parsed as Record<string, unknown> };
}
