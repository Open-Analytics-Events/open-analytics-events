// The hand-written types against the generated protobuf types (ADR-007): every message of the generated
// model has a counterpart here, and the fields of each match in both directions, or this test fails
// and names the field. It uses the TypeScript compiler API to inspect the domain types.
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getExtension,
  hasExtension,
  ScalarType,
  type DescField,
  type DescFile,
  type DescMessage,
} from "@bufbuild/protobuf";
import { field as validateField } from "@openanalyticsevents/proto/buf/validate/validate_pb.ts";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN = join(HERE, "../../proto/src/gen/oae/v1");
const MODEL = join(HERE, "../src/index.ts");

/** The generated message, by name, and the domain type that is its counterpart. */
const COUNTERPARTS: Record<string, string> = {
  Identify: "Identify",
  Track: "Track",
  Page: "Page",
  Screen: "Screen",
  Group: "Group",
  Alias: "Alias",
  CommonFields: "CommonFields & M.SharedFields",
  Context: "Context",
  "Context.OaeContext": "OaeContext",
  UserTraits: "UserTraits",
  GroupTraits: "GroupTraits",
  Address: "Address",
  Organization: "Organization",
};
/** Generated messages with no domain type on purpose. */
const NO_COUNTERPART = {
  Batch: "the batch is the binding's envelope, not a model concept",
};
/**
 * Fields a domain type has beyond its generated message, with the reason.
 * Anything else on a domain type that is not in the generated message fails the test.
 */
const EXTRA_DOMAIN_FIELDS: Record<string, Record<string, string>> = {
  CommonFields: {
    type: "discriminant of every call; in proto each call message declares its own const type",
  },
};

/**
 * Fields whose domain type differs from the direct protobuf mapping on purpose, with the reason.
 * Keyed by `Message.field`, value is `{ type, reason }` where `type` is the expected TypeScript type
 * (using `M.` for domain types).
 */
const TYPE_EXCEPTIONS: Record<string, { type: string; reason: string }> = {
  "Identify.traits": {
    type: "M.UserTraits",
    reason: "open object typed with the standard user traits",
  },
  "Group.traits": {
    type: "M.GroupTraits",
    reason: "open object typed with the standard group traits",
  },
  "CommonFields.traits": {
    type: "M.UserTraits | M.GroupTraits",
    reason: "shared traits field covers both identify and group calls",
  },
};

/** Whether a proto field is marked required by Protovalidate. */
function isProtoRequired(field: DescField): boolean {
  const opts = field.proto.options;
  if (!opts || !hasExtension(opts, validateField)) return false;
  return getExtension(opts, validateField).required === true;
}

/** The string.const constraint of a proto field, if any. */
function protoStringConst(field: DescField): string | undefined {
  const opts = field.proto.options;
  if (!opts || !hasExtension(opts, validateField)) return undefined;
  const rules = getExtension(opts, validateField);
  if (rules.type.case === "string" && rules.type.value.const) {
    return rules.type.value.const;
  }
  return undefined;
}

function scalarToTs(scalar: ScalarType, constVal?: string): string {
  switch (scalar) {
    case ScalarType.STRING:
      return constVal !== undefined ? JSON.stringify(constVal) : "string";
    case ScalarType.INT32:
    case ScalarType.UINT32:
    case ScalarType.SINT32:
    case ScalarType.FIXED32:
    case ScalarType.SFIXED32:
    case ScalarType.FLOAT:
    case ScalarType.DOUBLE:
      return "number";
    case ScalarType.INT64:
    case ScalarType.UINT64:
    case ScalarType.SINT64:
    case ScalarType.FIXED64:
    case ScalarType.SFIXED64:
      return "bigint";
    case ScalarType.BOOL:
      return "boolean";
    case ScalarType.BYTES:
      return "Uint8Array";
  }
}

function messageToTs(message: DescMessage): string {
  if (message.typeName === "google.protobuf.Struct") return "Record<string, unknown>";
  const rel = message.typeName.replace("oae.v1.", "");
  const counterpart = COUNTERPARTS[rel];
  if (!counterpart) throw new Error(`no counterpart for nested message ${message.typeName}`);
  return `M.${counterpart}`;
}

/** The TypeScript type implied by a generated protobuf field (excluding optionality). */
function expectedTsType(parentName: string, field: DescField): string {
  const key = `${parentName}.${field.jsonName}`;
  const exception = TYPE_EXCEPTIONS[key];
  if (exception) return exception.type;
  switch (field.fieldKind) {
    case "scalar":
      return scalarToTs(field.scalar, protoStringConst(field));
    case "message":
      return messageToTs(field.message);
    case "list": {
      const elem =
        field.listKind === "scalar"
          ? scalarToTs(field.scalar)
          : field.listKind === "message"
            ? messageToTs(field.message)
            : "number";
      return `(${elem})[]`;
    }
    case "map": {
      const k = scalarToTs(field.mapKey);
      const v =
        field.mapKind === "scalar"
          ? scalarToTs(field.scalar)
          : field.mapKind === "message"
            ? messageToTs(field.message)
            : "number";
      return `Record<${k}, ${v} | undefined>`;
    }
    case "enum":
      return "number";
  }
}

/** Build a TypeScript program for a virtual file that sees the domain types as `M`. */
function createProgram(lines: string[]): { program: ts.Program; file: string } {
  const file = join(HERE, "check.ts");
  const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists } = host;
  host.readFile = (path) =>
    path === file ? `import type * as M from "${MODEL}";\n${lines.join("\n")}` : readFile(path);
  host.fileExists = (path) => path === file || fileExists(path);
  return { program: ts.createProgram([file], options, host), file };
}

/** The diagnostics of a program made of `lines`, which see the domain types as `M`. */
function compile(lines: string[]): ts.DiagnosticWithLocation[] {
  const { program, file } = createProgram(lines);
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d): d is ts.DiagnosticWithLocation => d.file?.fileName === file);
}

/** Named properties of each domain type in COUNTERPARTS, keyed by proto message name. */
function inspectDomainProperties(): Record<string, Set<string>> {
  const entries = Object.entries(COUNTERPARTS);
  const lines = entries.map(([, domain], i) => `export type T${i} = M.${domain};`);
  const { program, file } = createProgram(lines);
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(file);
  if (!sf) throw new Error("virtual source file missing");
  const result: Record<string, Set<string>> = {};
  for (const stmt of sf.statements) {
    if (!ts.isTypeAliasDeclaration(stmt)) continue;
    const match = /^T(\d+)$/.exec(stmt.name.text);
    if (!match) continue;
    const [protoName] = entries[Number(match[1])]!;
    const type = checker.getTypeAtLocation(stmt);
    result[protoName] = new Set(checker.getPropertiesOfType(type).map((sym) => sym.getName()));
  }
  return result;
}

let model: Record<string, DescMessage> = {};
let domainProps: Record<string, Set<string>> = {};
/** A message and the messages nested in it, by name relative to the package. */
function add(message: DescMessage): void {
  model[message.typeName.replace("oae.v1.", "")] = message;
  for (const nested of message.nestedMessages) add(nested);
}

beforeAll(async () => {
  model = {};
  for (const name of readdirSync(GEN).filter((f) => f.endsWith("_pb.ts"))) {
    const mod = (await import(join(GEN, name))) as Record<string, unknown>;
    for (const exported of Object.values(mod))
      if (exported && typeof exported === "object" && "messages" in exported)
        for (const message of (exported as DescFile).messages) add(message);
  }
  domainProps = inspectDomainProperties();
});

describe("the domain layer over the generated types", () => {
  it("covers every message of the generated model", () => {
    expect(Object.keys(model).sort()).toEqual(
      [...Object.keys(COUNTERPARTS), ...Object.keys(NO_COUNTERPART)].sort(),
    );
    expect(Object.values(model).map((m) => m.typeName)).toContain("oae.v1.Track");
  });

  it("gives every field of every generated message a counterpart", () => {
    const missing: string[] = [];
    let count = 0;
    for (const [name, message] of Object.entries(model)) {
      const props = domainProps[name];
      if (!props) continue;
      for (const field of message.fields) {
        count++;
        if (!props.has(field.jsonName)) missing.push(`${name}.${field.jsonName}`);
      }
    }
    expect(count).toBeGreaterThan(80);
    expect(missing).toEqual([]);
  });

  it("keeps no field on a domain type that the generated model does not have", () => {
    const extra: string[] = [];
    const staleExceptions: string[] = [];
    for (const [name, message] of Object.entries(model)) {
      const props = domainProps[name];
      if (!props) continue;
      const protoFields = new Set(message.fields.map((f) => f.jsonName));
      const allowed = EXTRA_DOMAIN_FIELDS[name] ?? {};
      for (const prop of props) {
        if (!protoFields.has(prop) && !(prop in allowed)) {
          extra.push(`${name}.${prop}`);
        }
      }
      for (const exception of Object.keys(allowed)) {
        if (!props.has(exception) || protoFields.has(exception)) {
          staleExceptions.push(`${name}.${exception}`);
        }
      }
    }
    expect(extra).toEqual([]);
    expect(staleExceptions).toEqual([]);
  });

  it("matches the type and requiredness of every generated field", () => {
    const lines: string[] = [
      `type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;`,
      `type IsOptional<T, K extends keyof T> = undefined extends T[K] ? true : false;`,
    ];
    const labels: string[] = [];
    const headerLines = lines.length;
    for (const [name, message] of Object.entries(model)) {
      const domain = COUNTERPARTS[name];
      if (!domain) continue;
      for (const field of message.fields) {
        const expected = expectedTsType(name, field);
        const required = isProtoRequired(field);
        const fieldRef = `(M.${domain})[${JSON.stringify(field.jsonName)}]`;
        labels.push(`${name}.${field.jsonName} (type != ${expected})`);
        lines.push(
          `const t${labels.length}: Eq<Exclude<${fieldRef}, undefined>, ${expected}> = true;`,
        );
        labels.push(`${name}.${field.jsonName} (required != ${required})`);
        lines.push(
          `const r${labels.length}: Eq<IsOptional<M.${domain}, ${JSON.stringify(field.jsonName)}>, ${!required}> = true;`,
        );
      }
    }
    const fields = new Set(
      Object.entries(model).flatMap(([name, m]) => m.fields.map((f) => `${name}.${f.jsonName}`)),
    );
    expect(Object.keys(TYPE_EXCEPTIONS).filter((key) => !fields.has(key))).toEqual([]);
    expect(labels.length).toBeGreaterThan(160);
    // Line 0 is the `import type * as M` line, followed by `headerLines` helper type aliases.
    const mismatches = compile(lines).map((d) => {
      const idx = d.file.getLineAndCharacterOfPosition(d.start).line - 1 - headerLines;
      return (
        labels[idx] ?? `unknown line ${idx}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`
      );
    });
    expect(mismatches).toEqual([]);
  });
});

describe("the calls in use", () => {
  const compiles = (line: string) => compile([line]).length === 0;

  it("do not compile without the field the call requires", () => {
    expect(compiles(`const a: M.TrackFields = { userId: "u" };`)).toBe(false);
    expect(compiles(`const a: M.GroupFields = { userId: "u" };`)).toBe(false);
    expect(compiles(`const a: M.AliasFields = { userId: "u" };`)).toBe(false);
    // A client may fill userId itself: the browser does, from the last identify.
    expect(compiles(`const a: M.AliasFields = { previousId: "p" };`)).toBe(true);
    expect(compiles(`const a: M.TrackFields = { event: "Signed up" };`)).toBe(true);
    expect(compiles(`const a: M.GroupFields = { groupId: "g", event: "no" };`)).toBe(false);
  });

  it("leave the library's own fields to the library", () => {
    for (const field of ["type", "messageId", "sentAt", "writeKey"])
      expect(compiles(`const a: M.TrackFields = { event: "e", ${field}: "x" };`), field).toBe(
        false,
      );
  });

  it("keep the type of each call to its name", () => {
    expect(compiles(`const a: M.Message = { type: "track", event: "e" };`)).toBe(true);
    expect(compiles(`const a: M.Message = { type: "signed_up", event: "e" };`)).toBe(false);
    expect(compiles(`const a: M.Message = { type: "alias", event: "e" };`)).toBe(false);
    expect(compiles(`const a: M.Message = { type: "alias", userId: "u", previousId: "p" };`)).toBe(
      true,
    );
  });
});
