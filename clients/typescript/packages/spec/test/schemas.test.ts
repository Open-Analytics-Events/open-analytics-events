import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Json,
  MESSAGES,
  TCK,
  REPO,
  annotationRules,
  documentedRules,
  failingRules,
  ingestSchemas,
  jsonDir,
  object,
  validate,
} from "./format";

// The engineering spec is kept out of the public repository; what compares with it needs a copy.
const hasEngineeringSpec = existsSync(join(REPO, "docs/OAE-spec.md"));

const CALLS = ["identify", "track", "page", "screen", "group", "alias"];
const FILES = [
  ...CALLS.map((call) => `${call}.schema.json`),
  "batch.schema.json",
  "common.schema.json",
  "context.schema.json",
].sort();

describe("ingest schemas", () => {
  const known = documentedRules();

  it("has a schema for each call, for the batch and for the shared definitions", () => {
    expect([...ingestSchemas().keys()].sort()).toEqual(FILES);
  });

  it("declares the 2020-12 dialect and has a relative file name as $id", () => {
    for (const [file, schema] of ingestSchemas()) {
      expect(object(schema).$schema, file).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(object(schema).$id, file).toBe(file);
    }
  });

  it("annotates constraints only with rules the documents define", () => {
    const unknown = new Set<string>();
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node)) {
        if (key === "x-oae-rule")
          for (const rule of annotationRules(value as Json | undefined))
            if (!known.has(rule)) unknown.add(rule);
        walk(value);
      }
    };
    for (const schema of ingestSchemas().values()) walk(schema);
    expect([...unknown]).toEqual([]);
  });
});

describe("TCK message cases", () => {
  interface MessageCase {
    id: string;
    title: string;
    schema: string;
    valid: boolean;
    sender?: string;
    rules: string[];
    message: Json;
    reason?: { rule: string; pointer: string };
  }
  const cases = jsonDir(MESSAGES).map(([name, data]) => ({
    name,
    ...(object(data) as unknown as MessageCase),
  }));

  it("has stable, unique ids equal to the file names", () => {
    const ids = cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(cases.length);
    expect(ids).toEqual(cases.map((c) => c.name));
  });

  it("names only rules the documents define", () => {
    const known = documentedRules();
    const unknown = cases.flatMap((c) => c.rules).filter((rule) => !known.has(rule));
    expect(unknown).toEqual([]);
  });

  for (const c of cases) {
    const id = String(c.id);
    const schema = `${String(c.schema)}.schema.json`;
    const valid = c.valid === true;
    it(`${id} is ${valid ? "accepted" : `rejected for ${String(object(c.reason!).rule)}`} by ${schema}`, () => {
      const message = c.message!;
      if (valid) {
        expect(validate(schema, message), id).toEqual([]);
      } else {
        const reason = object(c.reason!);
        const pointer = String(reason.pointer);
        expect(validate(schema, message).length, `${id} must not validate`).toBeGreaterThan(0);
        expect(
          failingRules(schema, message, pointer),
          `${id}: rules failing at ${pointer}`,
        ).toContain(String(reason.rule));
        const listed = c.rules;
        expect(listed, `${id} lists the rule of its reason`).toContain(String(reason.rule));
      }
    });
  }

  it("what an OAE library sends always has a messageId and the format version", () => {
    for (const c of cases.filter((c) => c.sender === "oae-library")) {
      const items =
        String(c.schema) === "batch" ? (object(c.message!).batch as Json[]) : [c.message!];
      for (const item of items) {
        const m = object(item);
        expect(String(m.messageId), String(c.id)).toMatch(
          /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
        );
        expect(object(object(m.context ?? null).oae ?? null), String(c.id)).toEqual({
          specVersion: "1.0",
        });
      }
    }
  });

  it.skipIf(!hasEngineeringSpec)(
    "the normative example of the engineering spec is a case, verbatim",
    () => {
      const spec = readFileSync(join(REPO, "docs/OAE-spec.md"), "utf8");
      const block = spec.match(/### Normative example \(track\)\n\n```json\n([\s\S]*?)```/)?.[1];
      expect(block, "the spec keeps its normative example").toBeTypeOf("string");
      const normative = JSON.parse(block!.trim()) as Json;
      expect(cases.find((c) => c.id === "msg-track-normative")!.message).toEqual(normative);
      expect(validate("track.schema.json", normative)).toEqual([]);
    },
  );
});

describe("documents", () => {
  const read = (path: string) => readFileSync(join(REPO, path), "utf8");

  it.skipIf(!hasEngineeringSpec)("docs/SPEC.md is a verbatim copy of the engineering spec", () => {
    expect(read("docs/SPEC.md")).toBe(read("docs/OAE-spec.md"));
  });

  it("the model names no encoding or transport detail", () => {
    const prose = read("spec/model.md").replace(/\]\([^)]*\)/g, "]");
    expect(prose.match(/\b(HTTPS?|JSON|headers?|endpoints?)\b|\/v\d/gi)).toBeNull();
  });
});

describe("OpenTelemetry mapping", () => {
  it("gives every field the model names a target or a stated gap", () => {
    const model = readFileSync(join(TCK, "..", "model.md"), "utf8");
    const mapping = readFileSync(join(TCK, "..", "mappings", "opentelemetry.md"), "utf8");
    // The first cell of each model table row, e.g. "| `event` | track | ...": every backticked name in it.
    const names = [
      ...model.matchAll(/^\| ((?:`[a-zA-Z.]+`[^|]*?)?) \|/gm),
      ...model.matchAll(/^\| `([^`]+)`(?:, `([^`]+)`)* \|/gm),
    ]
      .flatMap((m) => [...m[0].split("|")[1]!.matchAll(/`([a-zA-Z.]+)`/g)].map((n) => n[1]!))
      .filter((name) => name !== "…");
    expect(names.length).toBeGreaterThan(25);
    const unmapped = [...new Set(names)].filter((name) => !mapping.includes(name));
    expect(unmapped).toEqual([]);
  });
});
