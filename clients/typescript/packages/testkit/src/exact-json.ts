// JSON that keeps numbers a double cannot hold: `CE-numbers` cannot be judged on rounded values.
import type { Json } from "@openanalyticsevents/spec";

// Node 24 has both; TypeScript's ES2022 library does not declare them.
const raw = JSON as unknown as {
  rawJSON(text: string): object;
  isRawJSON(value: unknown): value is { rawJSON: string };
};
type SourceReviver = (key: string, value: unknown, context: { source?: string }) => unknown;

/** The mathematical value of a JSON number, so that `100`, `1e2` and `100.0` are equal. */
function canonical(source: string): string {
  const [, sign, int, fraction = "", exponent = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source)!;
  const all = `${int}${fraction}`.replace(/^0+/, "");
  const digits = all.replace(/0+$/, "");
  if (digits === "") return "0";
  return `${sign}${digits}e${Number(exponent) - fraction.length + all.length - digits.length}`;
}

/** Like `JSON.parse`, but a number that a double would change stays as written (`JSON.rawJSON`). */
export function parseExact(text: string): Json {
  const reviver: SourceReviver = (_key, value, context) => {
    if (typeof value !== "number" || context.source === undefined) return value;
    const same = Number.isFinite(value) && canonical(context.source) === canonical(String(value));
    return same ? value : raw.rawJSON(context.source);
  };
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown) as Json;
}

/** The value of a number `parseExact` kept as written, else undefined. */
export function exactNumber(value: unknown): string | undefined {
  return raw.isRawJSON(value) ? canonical(value.rawJSON) : undefined;
}
