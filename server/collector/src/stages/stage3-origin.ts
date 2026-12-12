import type { SourceConfig } from "../types.ts";

export type OriginCheckResult =
  | { readonly ok: true; readonly allowOrigin?: string }
  | {
      readonly ok: false;
      readonly status: 403;
      readonly code: "forbidden_origin";
      readonly message: string;
    };

/**
 * Stage 3: if an `Origin` header is present, check it against the source's `allowedOrigins`.
 * When `allowedOrigins` is empty, browser origins are rejected (server-side calls omit `Origin`).
 */
export function checkOrigin(
  originHeader: string | undefined,
  source: SourceConfig,
): OriginCheckResult {
  if (!originHeader) {
    return { ok: true };
  }
  if (source.allowedOrigins.includes(originHeader)) {
    return { ok: true, allowOrigin: originHeader };
  }
  return {
    ok: false,
    status: 403,
    code: "forbidden_origin",
    message: "Origin is not allowed for this source",
  };
}

/**
 * Checks whether an `Origin` is allowed by any configured source (used for `OPTIONS /v1/*`
 * CORS preflight requests, which browsers send without `Authorization`).
 */
export function isPreflightOriginAllowed(
  originHeader: string | undefined,
  sources: readonly SourceConfig[],
): boolean {
  if (!originHeader) return false;
  return sources.some((source) => source.allowedOrigins.includes(originHeader));
}
