// Access to the format documents and compiled ingest schemas.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import addFormats from "ajv-formats";
import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchema, ErrorObject, ValidateFunction } from "ajv";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "../../../../..");
const BUNDLED_SPEC = join(HERE, "spec");
export const SPEC = existsSync(BUNDLED_SPEC) ? BUNDLED_SPEC : join(REPO, "spec");
export const INGEST = join(SPEC, "schemas", "ingest");
export const TCK = join(SPEC, "tck");
export const MESSAGES = join(TCK, "messages");

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = Record<string, Json>;

export function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, "utf8")) as Json;
}

export function object(value: Json): JsonObject {
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new Error(`not an object: ${JSON.stringify(value)}`);
  }
  return value;
}

/** Every `.json` file of a directory, sorted by name, as [name without extension, parsed]. */
export function jsonDir(path: string): [string, Json][] {
  return readdirSync(path)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => [name.slice(0, -5), readJson(join(path, name))]);
}

/** Rule ids of an `x-oae-rule` annotation (space separated). */
export function annotationRules(value: Json | undefined): string[] {
  return typeof value === "string" ? value.split(/\s+/) : [];
}

export interface Failure {
  rule: string;
  pointer: string;
  message: string;
}

const ajv = addFormats(new Ajv2020({ allErrors: true, strict: true }));
ajv.addKeyword("x-oae-rule");

const sources = new Map<string, Json>();
for (const name of readdirSync(INGEST)
  .filter((n) => n.endsWith(".json"))
  .sort()) {
  sources.set(name, readJson(join(INGEST, name)));
}

/** The schema documents by `$id`. */
export function ingestSchemas(): Map<string, Json> {
  return sources;
}

/** An Ajv over given schema documents, compiled in strict mode, with the rules of `x-oae-rule`. */
export class Validator {
  private readonly sources: Map<string, Json>;
  private readonly ajv: ReturnType<typeof addFormats>;

  constructor(sources: Map<string, Json>) {
    this.sources = new Map(sources);
    this.ajv = addFormats(new Ajv2020({ allErrors: true, strict: true }));
    this.ajv.addKeyword("x-oae-rule");
    for (const schema of this.sources.values()) this.ajv.addSchema(schema as unknown as AnySchema);
  }

  /** Compiles an external schema against the registered documents. */
  compileSchema(schema: AnySchema): ValidateFunction {
    this.validator("track.schema.json");
    return this.ajv.compile(schema);
  }

  /** A compiled validator for one document, by `$id` (for example `track.schema.json`). */
  validator(file: string): ValidateFunction<Json> {
    return (
      this.ajv.getSchema(file) ?? this.ajv.compile(this.sources.get(file) as unknown as AnySchema)
    );
  }

  /**
   * The rules a failed keyword belongs to, from the schema's `x-oae-rule` annotations.
   * Walks `schemaPath` (`#/properties/event/maxLength`) through the schema, following `$ref`s.
   */
  rulesAtPath(schemaPath: string): string[] {
    // Ajv reports the path relative to the schema the failing keyword lives in: "common.schema.json#/$defs/x/minLength".
    // After a failed anyOf over several documents it reports no base ("#/allOf/0/required"); then every document
    // that has that path contributes its annotation.
    // A document compiled on its own is reported without the "#": "context.schema.json/properties/...".
    let [base, pointer = ""] = schemaPath.split("#");
    if (!schemaPath.includes("#")) {
      const owner = [...this.sources.keys()].find((id) => schemaPath.startsWith(`${id}/`));
      if (owner) [base, pointer] = [owner, schemaPath.slice(owner.length)];
    }
    const bases = base ? [base] : [...this.sources.keys()];
    const rules = new Set<string>();
    for (const id of bases) {
      const found = this.walk(id, pointer);
      if (found) for (const rule of found) rules.add(rule);
    }
    return [...rules];
  }

  /** Annotations on the keyword at `path` and on its parent schema; undefined when there is no such path. */
  private walk(rootId: string, path: string): string[] | undefined {
    const sources = this.sources;
    const segments = path.replace(/^\/?/, "").split("/").filter(Boolean);
    let fileId = rootId;
    let node: Json | undefined = sources.get(rootId);
    for (let i = 0; i < segments.length; i++) {
      // Follow $refs, with or without sibling keys: the keyword's path is inside the target.
      for (let hops = 0; isObject(node) && typeof node.$ref === "string"; hops++) {
        if (hops > 20) return undefined;
        const [refFile, refPointer = ""] = node.$ref.split("#");
        fileId = refFile || fileId;
        const target = sources.get(fileId);
        node = refPointer ? refPointer.replace(/^\//, "").split("/").reduce(at, target) : target;
      }
      if (node === undefined || node === null) return undefined;
      if (i === segments.length - 1) {
        if (!isObject(node) || !Object.hasOwn(node, segments[i]!)) return undefined;
        const keyword = node[segments[i]!];
        const onKeyword = isObject(keyword) ? annotationRules(keyword["x-oae-rule"]) : [];
        return [...new Set([...onKeyword, ...annotationRules(node["x-oae-rule"])])];
      }
      node = Array.isArray(node)
        ? node[Number(segments[i])]
        : isObject(node)
          ? node[segments[i]!]
          : undefined;
    }
    return [];
  }

  /** Validates `data` with one document; returns every failure, with its rule ("" when unannotated). */
  validate(file: string, data: Json): Failure[] {
    const check = this.validator(file);
    if (check(data)) return [];
    // A failure without an annotation still counts: dropping it would let a rejected message pass as valid.
    return (check.errors ?? []).map((error) => ({
      rule: this.rulesAtPath(error.schemaPath)[0] ?? "",
      pointer: pointerOf(error),
      message: error.message ?? "",
    }));
  }

  /** Every rule found at a pointer, from all failing keywords there. */
  failingRules(file: string, data: Json, pointer: string): Set<string> {
    const check = this.validator(file);
    if (check(data)) return new Set();
    const rules = new Set<string>();
    for (const error of check.errors ?? []) {
      if (pointerOf(error) === pointer) {
        for (const rule of this.rulesAtPath(error.schemaPath)) rules.add(rule);
      }
    }
    return rules;
  }
}

export function isObject(node: Json | undefined): node is JsonObject {
  return node !== null && node !== undefined && typeof node === "object" && !Array.isArray(node);
}

function at(node: Json | undefined, segment: string): Json | undefined {
  return isObject(node) ? node[segment] : undefined;
}

function pointerOf(error: ErrorObject): string {
  const extra =
    error.keyword === "required"
      ? `/${String(error.params.missingProperty)}`
      : error.keyword === "additionalProperties"
        ? `/${String(error.params.additionalProperty)}`
        : "";
  return `${error.instancePath}${extra}` || "/";
}

/** The validator over the ingest schemas of spec/schemas/ingest. */
export const ingest = new Validator(sources);

/** Compiles an external schema against the registered ingest schemas. */
export function compileSchema(schema: AnySchema): ValidateFunction {
  return ingest.compileSchema(schema);
}

/** A compiled validator for one ingest schema, by file name (for example `track.schema.json`). */
export function validator(file: string): ValidateFunction<Json> {
  return ingest.validator(file);
}

/** The rules a failed keyword belongs to, from the schema's `x-oae-rule` annotations. */
export function rulesAtPath(schemaPath: string): string[] {
  return ingest.rulesAtPath(schemaPath);
}

/** Validates `data` with one ingest schema; returns every failure, with its rule ("" when unannotated). */
export function validate(file: string, data: Json): Failure[] {
  return ingest.validate(file, data);
}

/** Every rule found at a pointer, from all failing keywords there. */
export function failingRules(file: string, data: Json, pointer: string): Set<string> {
  return ingest.failingRules(file, data, pointer);
}
