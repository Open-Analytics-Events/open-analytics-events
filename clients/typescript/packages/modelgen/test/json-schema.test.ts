// The JSON Schema generator against the schemas of spec/ and the TCK message cases.
import { create, fromBinary, getExtension, setExtension, toBinary } from "@bufbuild/protobuf";
import {
  FieldOptionsSchema,
  FileDescriptorSetSchema,
  MessageOptionsSchema,
  type FileDescriptorSet,
} from "@bufbuild/protobuf/wkt";
import { INGEST, REPO, Validator, ingestSchemas, object } from "@openanalyticsevents/spec";
import {
  field as validateField,
  FieldRulesSchema,
  message as validateMessage,
  MessageRulesSchema,
} from "@openanalyticsevents/proto/buf/validate/validate_pb.ts";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, runGenerators } from "../src/cli.ts";
import { generate } from "../src/json-schema.ts";

const set = compile();
const generated = generate(set);
const after = new Validator(new Map([...ingestSchemas(), ...generated]));

describe("the generated ingest schemas", () => {
  it("come from every written definition, and compile in strict mode", () => {
    expect(generated.has("track.schema.json")).toBe(true);
    for (const file of generated.keys()) after.validator(file);
  });

  it("are the same on two runs", () => {
    expect(Object.fromEntries(generate(compile()))).toEqual(Object.fromEntries(generated));
  });

  it("are what is committed under spec/schemas/ingest", () => {
    expect(Object.fromEntries(ingestSchemas())).toEqual(Object.fromEntries(generated));
  });

  it("are written to a scratch directory by a check, never over the committed ones", () => {
    const stamps = () => [...ingestSchemas().keys()].map((f) => statSync(join(INGEST, f)).mtimeMs);
    const before = stamps();
    const scratch = join(REPO, "work/tmp/model/test/spec");
    runGenerators(scratch);
    expect(stamps()).toEqual(before);
    expect(readdirSync(join(scratch, "schemas/ingest")).sort()).toEqual(
      [...generated.keys()].sort(),
    );
  }, 60_000);

  it("name the call in their title and keep the comments as descriptions", () => {
    const track = object(generated.get("track.schema.json")!);
    expect(track.title).toBe("OAE track message (format 1.0)");
    expect(object(object(track.properties!).event!).description).toBe(
      "Name of what the user did. Not empty, at most 200 characters.",
    );
    expect(object(object(track.properties!).context!)).toEqual({
      $ref: "common.schema.json#/$defs/context",
    });
    const defs = object(object(generated.get("common.schema.json")!).$defs!);
    expect(object(defs.context!)).toEqual({
      $ref: "context.schema.json",
    });
  });
});

describe("the rules of the generator", () => {
  /** A deep copy of the compiled definitions, to break one rule at a time. */
  const mutated = (): FileDescriptorSet =>
    fromBinary(FileDescriptorSetSchema, toBinary(FileDescriptorSetSchema, set));
  const trackOf = (s: FileDescriptorSet) =>
    s.file
      .find((f) => f.name === "oae/v1/track.proto")!
      .messageType.find((m) => m.name === "Track")!;

  it("refuses a message rule it has no schema for", () => {
    const s = mutated();
    const options = trackOf(s).options ?? create(MessageOptionsSchema);
    const rules = getExtension(options, validateMessage) ?? create(MessageRulesSchema);
    rules.cel[0]!.id = "M-something-new";
    setExtension(options, validateMessage, rules);
    trackOf(s).options = options;
    expect(() => generate(s)).toThrow(/no schema for the message rule\(s\) M-something-new/);
  });

  it("refuses a call field that differs from its shared definition", () => {
    const s = mutated();
    const field = trackOf(s).field.find((f) => f.name === "write_key")!;
    const options = field.options ?? create(FieldOptionsSchema);
    const rules = getExtension(options, validateField) ?? create(FieldRulesSchema);
    if (rules.type?.case !== "string") throw new Error("write_key has no string rules");
    rules.type.value.minLen = 2n;
    setExtension(options, validateField, rules);
    field.options = options;
    expect(() => generate(s)).toThrow(/Track\.writeKey differs from CommonFields\.writeKey/);
  });
});
