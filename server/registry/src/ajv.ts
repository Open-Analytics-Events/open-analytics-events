import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

/** Recursively collects all `x-oae-*` annotation keywords used in a schema. */
export function collectOaeKeywords(schema: unknown, out: Set<string>): void {
  if (schema === null || typeof schema !== "object") return;
  if (Array.isArray(schema)) {
    for (const item of schema) collectOaeKeywords(item, out);
    return;
  }
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k.startsWith("x-oae-")) out.add(k);
    collectOaeKeywords(v, out);
  }
}

/**
 * Creates an Ajv 2020-12 instance in strict mode with `ajv-formats` and `x-oae-*` annotations
 * registered (Rule 1). Any other unknown keyword fails compilation.
 */
export function createRegistryAjv(schemas: readonly unknown[]): Ajv2020 {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats.default(ajv);
  const keywords = new Set<string>(["x-oae-rule", "x-oae-pii", "x-oae-consent"]);
  for (const s of schemas) collectOaeKeywords(s, keywords);
  for (const kw of keywords) {
    ajv.addKeyword(kw);
  }
  return ajv;
}
