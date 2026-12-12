// Access to the format documents under spec/ (schemas, TCK cases, rule ids) for the tests.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SPEC } from "../src/format.ts";

export * from "../src/format.ts";

/** Markdown files under spec/, sorted. */
export function specMarkdown(): { file: string; text: string }[] {
  return readdirSync(SPEC, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({ file: `spec/${name}`, text: readFileSync(join(SPEC, name), "utf8") }));
}

/** Every rule id mentioned in backticks in spec/ Markdown: `M-…`, `B-…` and `CE-…`. */
export function documentedRules(): Set<string> {
  const ids = new Set<string>();
  for (const { text } of specMarkdown()) {
    for (const m of text.matchAll(/`((?:CE|[MB])-[a-z0-9-]+)`/g)) ids.add(m[1]!);
  }
  return ids;
}
