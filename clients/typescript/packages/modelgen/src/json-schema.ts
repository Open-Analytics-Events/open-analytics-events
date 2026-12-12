// The JSON Schema generator of the OAE model (ADR-007). It reads the compiled protobuf definitions of
// spec/proto (types, Protovalidate rules, the rule ids and comments) and writes the ingest schemas of
// spec/schemas/ingest. `cli.ts` is the entry point; the tests are in ../test.
import { create, getExtension } from "@bufbuild/protobuf";
import {
  FieldDescriptorProto_Type,
  FieldOptionsSchema,
  type DescriptorProto,
  type FieldDescriptorProto,
  type FileDescriptorSet,
  MessageOptionsSchema,
} from "@bufbuild/protobuf/wkt";
import {
  field_rules as oaeFieldRules,
  message_rules as oaeMessageRules,
  open as oaeOpen,
  required_rules as oaeRequiredRules,
  schema_format as oaeSchemaFormat,
} from "@openanalyticsevents/proto/oae/v1/annotations_pb.ts";
import {
  field as validateField,
  message as validateMessage,
} from "@openanalyticsevents/proto/buf/validate/validate_pb.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = Record<string, Json>;

/** The protobuf package of the model. */
export const PACKAGE = "oae.v1";
/** The calls, each a message that becomes the schema of its name. */
export const CALLS = ["identify", "track", "page", "screen", "group", "alias"] as const;
/** The messages that become a schema file, and the other way round. */
export const FILES: Record<string, string> = {
  ...Object.fromEntries(CALLS.map((call) => [capitalize(call), `${call}.schema.json`])),
  Context: "context.schema.json",
  Batch: "batch.schema.json",
  CommonFields: "common.schema.json",
};
/** The rule of a call's required field, when the field names none. */
export const CALL_REQUIRED = "M-call-required";
/** The message rules (Protovalidate CEL) and how each becomes schema keywords. */
const MESSAGE_RULES: Record<string, () => Json[]> = {
  "M-identity-least-one": () =>
    ["userId", "anonymousId"].map((name) => ({
      properties: { [name]: true },
      required: [name],
      "x-oae-rule": "M-identity-least-one",
    })),
};
const SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

interface Message {
  proto: DescriptorProto;
  /** Fully qualified, with the leading dot: `.oae.v1.Context.OaeContext`. */
  fqn: string;
  /** Path of the message in its file descriptor, for the comments. */
  path: number[];
  comment: string;
  comments: Map<FieldDescriptorProto, string>;
}

const STRUCT = ".google.protobuf.Struct";

/** Parses a descriptor set (with the comments) into the messages of the given package. */
export function model(set: FileDescriptorSet, pkg = PACKAGE): Map<string, Message> {
  const messages = new Map<string, Message>();
  for (const file of set.file) {
    if (file.package !== pkg) continue;
    const locations = new Map<string, string>();
    for (const location of file.sourceCodeInfo?.location ?? [])
      if (location.leadingComments)
        locations.set(location.path.join(","), location.leadingComments);
    const add = (proto: DescriptorProto, fqn: string, path: number[]): void => {
      const comments = new Map<FieldDescriptorProto, string>();
      proto.field.forEach((field, i) => {
        const text = locations.get([...path, 2, i].join(","));
        if (text) comments.set(field, text);
      });
      messages.set(fqn, {
        proto,
        fqn,
        path,
        comment: locations.get(path.join(",")) ?? "",
        comments,
      });
      proto.nestedType.forEach((nested, i) =>
        add(nested, `${fqn}.${nested.name}`, [...path, 3, i]),
      );
    };
    file.messageType.forEach((message, i) => add(message, `.${pkg}.${message.name}`, [4, i]));
  }
  if (messages.size === 0) throw new Error(`no message of package ${pkg}`);
  return messages;
}

/** The schema documents by file name. Throws when the definitions break a rule of this generator. */
export function generate(set: FileDescriptorSet): Map<string, Json> {
  const messages = model(set);
  const common = messages.get(`.${PACKAGE}.CommonFields`);
  if (!common) throw new Error("no CommonFields message: the schemas have no definitions");
  const defs = new Map<string, Json>();
  for (const field of common.proto.field) defs.set(jsonName(field), value(field, messages));

  const documents = new Map<string, Json>();
  for (const [name, file] of Object.entries(FILES)) {
    const message = messages.get(`.${PACKAGE}.${name}`);
    if (!message) continue; // a message not written yet
    documents.set(
      file,
      name === "CommonFields"
        ? definitions(message, defs, file)
        : objectSchema(message, messages, defs, file, true),
    );
  }
  return documents;
}

/** The default base URL of the published OAE schema registry (PLAN-11). */
export const REGISTRY_BASE_URL = "https://schemas.openanalyticsevents.io/oae";
/** Fields hoisted to the CloudEvents envelope or used only for auth; forbidden in `data` (CE-data). */
const FORBIDDEN_DATA_FIELDS = ["messageId", "type", "timestamp", "writeKey"] as const;
/** Fields hoisted from `context` to the CloudEvents envelope; forbidden in `data.context` (CE-trace-context). */
const FORBIDDEN_DATA_CONTEXT_FIELDS = ["traceparent", "tracestate"] as const;

/** The protobuf package of the CloudEvents `data` core schemas. */
export const DATA_PACKAGE = "oae.data.v1";

/** The core `data` schema documents by path under `registry/core` (e.g. `track/1.0.0.schema.json`). */
export function generateCore(
  set: FileDescriptorSet,
  registryBaseUrl = REGISTRY_BASE_URL,
): Map<string, Json> {
  const messages = model(set, DATA_PACKAGE);
  const documents = new Map<string, Json>();
  for (const call of CALLS) {
    const message = messages.get(`.${DATA_PACKAGE}.${capitalize(call)}Data`);
    if (!message) continue;
    const id = `${registryBaseUrl}/core/${call}/1.0.0.json`;
    const schema = objectSchema(message, messages, new Map(), id, true) as JsonObject;
    const props = { ...(schema.properties as JsonObject) };
    for (const forbidden of FORBIDDEN_DATA_FIELDS) props[forbidden] = false;
    if (props.context && typeof props.context === "object" && !Array.isArray(props.context)) {
      const ctx = { ...(props.context as JsonObject) };
      const ctxProps = { ...(ctx.properties as JsonObject) };
      for (const forbidden of FORBIDDEN_DATA_CONTEXT_FIELDS) ctxProps[forbidden] = false;
      ctx.properties = ctxProps;
      props.context = ctx;
    }
    schema.properties = props;
    documents.set(`${call}/1.0.0.schema.json`, schema);
  }
  return documents;
}

/** common.schema.json: the shared definitions, with their descriptions. */
function definitions(message: Message, defs: Map<string, Json>, file: string): Json {
  const { title, description } = split(message.comment);
  return {
    $schema: SCHEMA_DIALECT,
    $id: file,
    title,
    ...(description ? { description } : {}),
    $defs: Object.fromEntries(defs),
  };
}

/**
 * The schema of a message as a JSON object. As a document (`top`), it has `$schema`, `$id` and the
 * comment's first paragraph as title; inline, the field's own rule and description come from the field.
 */
function objectSchema(
  message: Message,
  messages: Map<string, Message>,
  defs: Map<string, Json>,
  file: string | undefined,
  top: boolean,
): Json {
  const options = message.proto.options ?? create(MessageOptionsSchema);
  const open = getExtension(options, oaeOpen);
  const rules = rulesOf(getExtension(options, oaeMessageRules));
  const { title, description } = split(message.comment);

  const properties: JsonObject = {};
  const required: Json[] = [];
  const requiredFields: string[] = [];
  // The required fields of a call carry M-call-required (or the rules the field names); of anything else
  // they are plain `required`.
  const call = CALLS.some((name) => message.fqn === `.${PACKAGE}.${capitalize(name)}`);
  for (const field of message.proto.field) {
    const name = jsonName(field);
    const own = value(field, messages);
    const def = message.fqn === `.${PACKAGE}.Batch` ? undefined : defs.get(name);
    if (def) {
      if (!equal(without(own, "description"), without(def, "description")))
        throw new Error(
          `${message.fqn}.${name} differs from CommonFields.${name}: ${JSON.stringify(own)} vs ${JSON.stringify(def)}`,
        );
      const commented = message.comments.get(field);
      properties[name] = {
        $ref: `common.schema.json#/$defs/${name}`,
        ...(commented ? { description: commented } : {}),
      };
    } else if (message.fqn === `.${PACKAGE}.Batch` && name === "batch") {
      properties[name] = batchItems(field, message);
    } else {
      properties[name] = own;
    }
    const validate = getExtension(field.options ?? create(FieldOptionsSchema), validateField);
    if (validate?.required) {
      const rule =
        getExtension(field.options ?? create(FieldOptionsSchema), oaeRequiredRules) ||
        CALL_REQUIRED;
      if (call)
        required.push({ properties: { [name]: true }, required: [name], "x-oae-rule": rule });
      else requiredFields.push(name);
    }
  }

  const cel = getExtension(options, validateMessage)?.cel ?? [];
  const unmapped = cel.filter((rule) => !(rule.id && rule.id in MESSAGE_RULES));
  if (unmapped.length)
    throw new Error(
      `${message.fqn}: no schema for the message rule(s) ${unmapped.map((r) => r.id).join(", ")}`,
    );

  return {
    ...(top ? { $schema: SCHEMA_DIALECT, $id: file, title } : {}),
    ...(description ? { description } : {}),
    ...(rules.length ? { "x-oae-rule": rules.join(" ") } : {}),
    type: "object",
    properties,
    ...(required.length ? { allOf: required } : {}),
    ...(requiredFields.length ? { required: requiredFields } : {}),
    ...(cel.length ? { anyOf: cel.flatMap((rule) => MESSAGE_RULES[rule.id]!()) } : {}),
    additionalProperties: open,
  };
}

/** The schema of a field's value: its type, Protovalidate rules, rule ids, format and comment. */
function value(field: FieldDescriptorProto, messages: Map<string, Message>): Json {
  const options = field.options ?? create(FieldOptionsSchema);
  const validate = getExtension(options, validateField);
  const rules = rulesOf(getExtension(options, oaeFieldRules));
  const format = getExtension(options, oaeSchemaFormat) || undefined;
  const comment = commentOf(field, messages);
  let value: JsonObject;
  if (isMap(field, messages)) {
    // A map is an object whose values have the entry's second field's type: `consent` maps names to booleans.
    const item = mapEntry(field, messages)?.proto.field[1];
    if (!item) throw new Error(`${field.name}: map without an entry`);
    value = {
      type: "object",
      additionalProperties: item.typeName === STRUCT ? { type: "object" } : scalar(item),
    };
  } else if (field.type === FieldDescriptorProto_Type.MESSAGE && field.typeName !== STRUCT) {
    const target = messages.get(field.typeName ?? "");
    if (!target) throw new Error(`${field.name}: unknown message ${field.typeName}`);
    const file = Object.entries(FILES).find(([name]) => target.fqn === `.${PACKAGE}.${name}`)?.[1];
    if (file) {
      value = { $ref: file };
    } else {
      const inline = objectSchema(target, messages, new Map(), undefined, false);
      // Inline, the field carries the rule and the description: the nested message has none of its own.
      value = without(inline, "description", "x-oae-rule") as JsonObject;
    }
  } else {
    value = scalar(field);
  }
  const string = validate?.type?.case === "string" ? validate.type.value : undefined;
  if (string?.minLen) value.minLength = Number(string.minLen);
  if (string?.maxLen) value.maxLength = Number(string.maxLen);
  if (string?.const) value.const = string.const;
  if (string?.pattern) value.pattern = string.pattern;
  if (isMap(field, messages)) {
    // The rule of a map is the rule of each of its values: `consent` is checked on every category.
    value.additionalProperties = {
      ...(value.additionalProperties as JsonObject),
      ...(rules.length ? { "x-oae-rule": rules.join(" ") } : {}),
    };
  }
  const rest = without(value, "type", "additionalProperties") as JsonObject;
  const out: JsonObject = {
    type: value.type!,
    ...(rules.length ? { "x-oae-rule": rules.join(" ") } : {}),
    ...rest,
    ...(format ? { format } : {}),
    ...(comment ? { description: comment } : {}),
    ...(value.additionalProperties !== undefined
      ? { additionalProperties: value.additionalProperties }
      : {}),
  };
  return out;
}

/** Scalars by protobuf type; a `Struct` is an open object. */
function scalar(field: FieldDescriptorProto): JsonObject {
  const type = field.typeName === STRUCT ? "object" : TYPES[field.type ?? 0];
  if (!type) throw new Error(`${field.name}: unsupported type ${field.type}`);
  return { type };
}

const TYPES: Partial<Record<FieldDescriptorProto_Type, string>> = {
  [FieldDescriptorProto_Type.STRING]: "string",
  [FieldDescriptorProto_Type.BOOL]: "boolean",
  [FieldDescriptorProto_Type.INT32]: "integer",
  [FieldDescriptorProto_Type.INT64]: "integer",
  [FieldDescriptorProto_Type.UINT32]: "integer",
  [FieldDescriptorProto_Type.UINT64]: "integer",
  [FieldDescriptorProto_Type.SINT32]: "integer",
  [FieldDescriptorProto_Type.SINT64]: "integer",
  [FieldDescriptorProto_Type.FIXED32]: "integer",
  [FieldDescriptorProto_Type.FIXED64]: "integer",
  [FieldDescriptorProto_Type.SFIXED32]: "integer",
  [FieldDescriptorProto_Type.SFIXED64]: "integer",
  [FieldDescriptorProto_Type.FLOAT]: "number",
  [FieldDescriptorProto_Type.DOUBLE]: "number",
};

/**
 * The `batch` of a Batch: any of the calls, at least one. The field is a repeated `Struct` in the
 * definitions because no protobuf field says "one of these six messages" and stays flat in JSON.
 */
function batchItems(field: FieldDescriptorProto, message: Message): Json {
  const options = field.options ?? create(FieldOptionsSchema);
  const rules = rulesOf(getExtension(options, oaeFieldRules));
  const comment = message.comments.get(field);
  const validate = getExtension(options, validateField);
  const minItems = validate?.type?.case === "repeated" ? validate.type.value.minItems : undefined;
  return {
    type: "array",
    ...(rules.length ? { "x-oae-rule": rules.join(" ") } : {}),
    ...(minItems ? { minItems: Number(minItems) } : {}),
    ...(comment ? { description: clean(comment) } : {}),
    items: { anyOf: CALLS.map((call) => ({ $ref: `${call}.schema.json` })) },
  };
}

/** The synthetic entry message of a map field, with `key` and `value`. */
function mapEntry(
  field: FieldDescriptorProto,
  messages: Map<string, Message>,
): Message | undefined {
  if (field.type !== FieldDescriptorProto_Type.MESSAGE) return undefined;
  return messages.get(field.typeName ?? "");
}

function isMap(field: FieldDescriptorProto, messages: Map<string, Message>): boolean {
  return mapEntry(field, messages)?.proto.options?.mapEntry === true;
}

/** The text of a field's comment, without the slashes, or undefined. */
function commentOf(
  field: FieldDescriptorProto,
  messages: Map<string, Message>,
): string | undefined {
  for (const message of messages.values()) {
    const text = message.comments.get(field);
    if (text !== undefined) return clean(text);
  }
  return undefined;
}

/** A comment without the `//` and the common leading space, trimmed. */
function clean(text: string): string {
  return (
    text
      .split("\n")
      .map((line) =>
        line
          .replace(/^\s*\/\//, "")
          .replace(/^ /, "")
          .trimEnd(),
      )
      .join("\n")
      .trim()
      // A paragraph is one line of prose, however it was wrapped in the .proto file.
      .split(/\n\s*\n/)
      .map((paragraph) => paragraph.replace(/\s*\n\s*/g, " "))
      .join("\n\n")
  );
}

/** The first paragraph of a comment is the title; the rest is the description. */
function split(comment: string): { title: string; description?: string } {
  const text = clean(comment);
  const [title = "", ...rest] = text.split(/\n\s*\n/);
  const description = rest.join("\n\n").trim();
  return { title, ...(description ? { description } : {}) };
}

function without(value: Json, ...keys: string[]): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function equal(a: Json, b: Json): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function rulesOf(option: string | undefined): string[] {
  return option ? option.split(/\s+/).filter(Boolean) : [];
}

/** The name of a field on the wire: protobuf's JSON name, `message_id` → `messageId`. */
export function jsonName(field: FieldDescriptorProto): string {
  return field.jsonName ?? field.name ?? "";
}

function capitalize(word: string): string {
  return word.replace(/^./, (c) => c.toUpperCase());
}
