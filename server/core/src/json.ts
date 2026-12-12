/**
 * Lossless JSON parsing and serialization (`CE-numbers`).
 *
 * Uses Node's native `JSON.rawJSON` / `JSON.isRawJSON` so integers above 2^53
 * and arbitrary-precision decimals pass through with their exact digits.
 */

interface RawJsonToken {
  readonly rawJSON: string;
}

interface RawJsonSupport {
  rawJSON(text: string): RawJsonToken;
  isRawJSON(value: unknown): value is RawJsonToken;
}

const rawJsonApi = JSON as unknown as RawJsonSupport;

export function parseJsonLossless(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && context?.source !== undefined) {
      if (String(value) !== context.source) {
        return rawJsonApi.rawJSON(context.source);
      }
    }
    return value;
  });
}

export function stringifyJsonLossless(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Returns a copy with `JSON.rawJSON` values converted to JS `number`s so
 * JSON Schema validators (e.g. Ajv) see standard numeric types while the
 * original lossless object remains untouched for CloudEvents serialization.
 */
export function toValidationView(value: unknown): unknown {
  if (rawJsonApi.isRawJSON(value)) {
    return Number(value.rawJSON);
  }
  if (Array.isArray(value)) {
    return value.map(toValidationView);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toValidationView(v)]));
  }
  return value;
}

/**
 * Deep clone that preserves `JSON.rawJSON` objects without turning them into
 * plain objects.
 */
export function cloneLossless<T>(value: T): T {
  if (rawJsonApi.isRawJSON(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(cloneLossless) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneLossless(v)])) as T;
  }
  return value;
}
