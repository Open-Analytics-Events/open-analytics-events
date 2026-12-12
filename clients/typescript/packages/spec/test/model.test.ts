import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SPEC, annotationRules, documentedRules, ingestSchemas, isObject, object } from "./format";

const CALLS = ["identify", "track", "page", "screen", "group", "alias"];
/** The context keys OAE defines, as `context.<key>`; `oae` also as `context.oae.specVersion`. */
const CONTEXT_NESTED: Record<string, string[]> = { oae: ["specVersion"] };

/** Cells of the rows of the Markdown table under `heading`, without the header and the separator. */
function table(markdown: string, heading: string): string[][] {
  const section = markdown.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .filter((cells) => cells.length > 1);
}

/** Every backticked name in a cell. */
const names = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

/** Every field of the ingest schemas, as the model's concept table writes it. */
function schemaFields(): Set<string> {
  const fields = new Set<string>();
  const schemas = ingestSchemas();
  for (const call of [...CALLS, "batch"]) {
    const properties = object(schemas.get(`${call}.schema.json`)!).properties!;
    for (const field of Object.keys(object(properties))) {
      if (call === "batch" && field === "batch") continue; // the binding's envelope, not a model field
      fields.add(field);
    }
  }
  const context = object(object(schemas.get("context.schema.json")!).properties!);
  for (const [key, definition] of Object.entries(context)) {
    fields.add(`context.${key}`);
    for (const nested of CONTEXT_NESTED[key] ?? []) {
      expect(
        isObject(definition) && isObject(definition.properties) && nested in definition.properties,
      ).toBe(true);
      fields.add(`context.${key}.${nested}`);
    }
  }
  return fields;
}

describe("the concept table of the model", () => {
  const rows = table(readFileSync(join(SPEC, "model.md"), "utf8"), "Concepts").filter(
    (cells) => !(cells[0]!.startsWith("other ") || cells[0] === "Field"),
  );
  const known = documentedRules();

  it("gives every field of the ingest schemas a concept", () => {
    const mapped = new Set(rows.flatMap((cells) => names(cells[0]!)));
    expect(mapped.size).toBeGreaterThan(20);
    const unmapped = [...schemaFields()].filter((field) => !mapped.has(field));
    expect(unmapped).toEqual([]);
  });

  it("names only fields that exist, with a concept and with rules the model defines", () => {
    const fields = schemaFields();
    const unknown = rows.flatMap((cells) => names(cells[0]!)).filter((name) => !fields.has(name));
    expect(unknown).toEqual([]);
    for (const cells of rows) {
      expect(cells.length, cells.join(" | ")).toBe(4);
      expect(cells[1], cells[0]!).not.toBe("");
      expect(cells[3], cells[0]!).toMatch(/`[MB]-|none/);
      const rules = annotationRules(cells[3]!.replaceAll("`", " ").trim());
      expect(cells[3] === "none" ? [] : rules.filter((rule) => !known.has(rule))).toEqual([]);
    }
  });
});

describe("the standard traits", () => {
  const traits = readFileSync(join(SPEC, "traits.md"), "utf8");
  const classes = table(traits, "Privacy classes").map((cells) => cells[0]);
  const sets = { "User traits": "identify", "Group traits": "group" } as const;

  it("define three privacy classes", () => {
    expect(classes).toEqual(["identifier", "personal", "organizational"]);
  });

  for (const [heading, call] of Object.entries(sets)) {
    it(`of ${heading.toLowerCase()} have a type and one of the classes, and are traits of ${call}`, () => {
      const rows = table(traits, heading);
      expect(rows.length).toBeGreaterThan(10);
      const schema = object(ingestSchemas().get(`${call}.schema.json`)!);
      expect(isObject(object(schema.properties!).traits)).toBe(true);
      for (const cells of rows) {
        expect(cells.length, cells.join(" | ")).toBe(4);
        expect(names(cells[0]!), cells[0]!).toHaveLength(1);
        expect(classes, cells.join(" | ")).toContain(cells[2]);
        expect(cells[1]).toMatch(/^(string|integer|Address|Organization)$/);
        expect(cells[3]).not.toBe("");
      }
    });
  }

  it("share their nested types", () => {
    const types = table(traits, "Shared types").map((cells) => cells[0]);
    expect(types).toEqual(["Address", "Organization"]);
  });
});
