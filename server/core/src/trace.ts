const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_PARENT_ID = "0".repeat(16);
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]+$/;

export function isValidTraceparent(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = TRACEPARENT_RE.exec(value);
  if (!m) return false;
  const [, version, traceId, parentId] = m;
  if (version === "ff") return false;
  if (traceId === ZERO_TRACE_ID) return false;
  if (parentId === ZERO_PARENT_ID) return false;
  return true;
}

export function isValidTracestate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    PRINTABLE_ASCII_RE.test(value)
  );
}

export interface ResolvedTraceContext {
  readonly traceparent?: string;
  readonly tracestate?: string;
}

/**
 * Resolve W3C Trace Context (`CE-trace-context`):
 * header beats body when provided; invalid values are ignored. `tracestate` is read only from
 * where the accepted `traceparent` came from.
 */
export function resolveTraceContext(input: {
  readonly headerTraceparent?: string;
  readonly headerTracestate?: string;
  readonly bodyTraceparent?: unknown;
  readonly bodyTracestate?: unknown;
}): ResolvedTraceContext {
  const fromHeader = isValidTraceparent(input.headerTraceparent);
  const traceparent = fromHeader ? input.headerTraceparent : input.bodyTraceparent;
  if (!isValidTraceparent(traceparent)) {
    return {};
  }

  const tracestate = fromHeader ? input.headerTracestate : input.bodyTracestate;
  return isValidTracestate(tracestate) ? { traceparent, tracestate } : { traceparent };
}
