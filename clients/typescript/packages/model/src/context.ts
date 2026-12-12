// `context`: the circumstances of a call. OAE defines some keys; every other key passes through untouched
// (M-context-open), hence the index signature.

/** The format revision a message follows: `"1.0"` (`M-spec-version`). */
export type FormatVersion = "1.0";
export const SPEC_VERSION: FormatVersion = "1.0";

/** Groups the calls of one visit: opaque, non-empty, never derived from a user identifier (`M-session-id`). */
export type SessionId = string;

/** W3C Trace Context as the fallback of a sender that cannot attach it to the request (`M-trace-context`). */
export interface TraceContext {
  /** A version `00` traceparent. */
  traceparent?: string | undefined;
  /** A valid tracestate. */
  tracestate?: string | undefined;
}

/** Category name to `true` or `false`; the vocabulary is the application's (`M-consent`). */
export type Consent = Record<string, boolean | undefined>;

/** Keys OAE reserves: today only `specVersion` (`M-oae-context`). */
export interface OaeContext {
  specVersion?: FormatVersion | undefined;
}

export type Context = TraceContext & {
  sessionId?: SessionId | undefined;
  consent?: Consent | undefined;
  /** The caller's IP address: set by server-side libraries only, personal data (`M-context-ip`). */
  ip?: string | undefined;
  oae?: OaeContext | undefined;
} & Record<string, unknown>;
