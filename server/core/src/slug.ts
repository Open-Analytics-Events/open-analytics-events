export type CoreCallType = "identify" | "track" | "page" | "screen" | "group" | "alias";

export type Result<T, E extends string = string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: E };

export const RESERVED_UNPLANNED_SLUG = "unplanned";

/**
 * Normative OAE slug algorithm (`CE-slug`):
 * 1. Normalize with Unicode NFKD and delete combining marks (`\p{M}`).
 * 2. Lowercase.
 * 3. Replace every run of characters outside `[a-z0-9]` with one `_`.
 * 4. Trim leading and trailing `_`.
 * 5. If empty, return `{ ok: false, code: "invalid_event_name" }`.
 * 6. If the first character is a digit, prefix `e_`.
 * 7. Truncate to 64 characters, then trim a trailing `_`.
 */
export function slug(eventName: string): Result<string, "invalid_event_name"> {
  let s = eventName
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (s.length === 0) {
    return { ok: false, code: "invalid_event_name" };
  }

  if (s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57) {
    s = `e_${s}`;
  }

  if (s.length > 64) {
    s = s.slice(0, 64).replace(/_+$/g, "");
  }

  return { ok: true, value: s };
}

export type TypeForInput =
  | {
      readonly call: Exclude<CoreCallType, "track">;
      readonly typePrefix: string;
      readonly major?: number;
    }
  | {
      readonly call: "track";
      readonly typePrefix: string;
      readonly planned: true;
      readonly slug: string;
      readonly major: number;
    }
  | {
      readonly call: "track";
      readonly typePrefix: string;
      readonly planned: false;
    };

/**
 * Normative CloudEvents `type` naming (`CE-type`).
 */
export function typeFor(input: TypeForInput): string {
  if (input.call !== "track") {
    const major = input.major ?? 1;
    return `${input.typePrefix}.${input.call}.v${major}`;
  }
  if (!input.planned) {
    return `${input.typePrefix}.track.${RESERVED_UNPLANNED_SLUG}.v1`;
  }
  return `${input.typePrefix}.track.${input.slug}.v${input.major}`;
}
