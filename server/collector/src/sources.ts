import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type {
  PiiAction,
  SinkConfig,
  SourceConfig,
  SourcesDocument,
  UnplannedMode,
} from "./types.ts";

const UNPLANNED_MODES = new Set<UnplannedMode>(["reject", "quarantine", "allow"]);
const PII_ACTIONS = new Set<PiiAction>(["hash", "drop", "allow"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseSinkConfig(raw: unknown, index: number): SinkConfig {
  if (!isRecord(raw)) {
    throw new Error(`sinks[${index}] must be a mapping`);
  }
  const name = raw.name;
  if (typeof name !== "string" || name.length === 0) {
    throw new Error(`sinks[${index}].name must be a non-empty string`);
  }
  const type = raw.type;
  if (typeof type !== "string" || type.length === 0) {
    throw new Error(`sinks[${index}].type must be a non-empty string`);
  }
  const required = raw.required === undefined ? true : Boolean(raw.required);
  const deadLetter =
    raw.dead_letter !== undefined
      ? Boolean(raw.dead_letter)
      : raw["dead-letter"] !== undefined
        ? Boolean(raw["dead-letter"])
        : false;
  const options = isRecord(raw.options) ? raw.options : {};
  return { name, type, required, deadLetter, options };
}

function parseSourceConfig(
  raw: unknown,
  index: number,
  env: Readonly<Record<string, string | undefined>>,
  knownSinks: ReadonlySet<string>,
): SourceConfig {
  if (!isRecord(raw)) {
    throw new Error(`sources[${index}] must be a mapping`);
  }
  const id = raw.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(`sources[${index}].id must be a non-empty string`);
  }
  const writeKeyEnv = raw.write_key_env;
  if (typeof writeKeyEnv !== "string" || writeKeyEnv.length === 0) {
    throw new Error(`sources[${index}].write_key_env must be a non-empty string`);
  }
  const writeKey = env[writeKeyEnv];
  if (typeof writeKey !== "string" || writeKey.length === 0) {
    throw new Error(
      `sources[${index}] ("${id}"): environment variable ${writeKeyEnv} is not set or empty`,
    );
  }

  let allowedOrigins: string[] = [];
  if (raw.allowed_origins !== undefined) {
    if (
      !Array.isArray(raw.allowed_origins) ||
      !raw.allowed_origins.every((o) => typeof o === "string")
    ) {
      throw new Error(`sources[${index}].allowed_origins must be an array of strings`);
    }
    allowedOrigins = [...raw.allowed_origins];
  }

  const unplannedModeRaw = raw.unplanned_mode ?? "quarantine";
  if (
    typeof unplannedModeRaw !== "string" ||
    !UNPLANNED_MODES.has(unplannedModeRaw as UnplannedMode)
  ) {
    throw new Error(`sources[${index}].unplanned_mode must be one of reject, quarantine, allow`);
  }

  const piiActionRaw = raw.pii_action ?? "hash";
  if (typeof piiActionRaw !== "string" || !PII_ACTIONS.has(piiActionRaw as PiiAction)) {
    throw new Error(`sources[${index}].pii_action must be one of hash, drop, allow`);
  }

  const keepIp = raw.keep_ip === undefined ? false : Boolean(raw.keep_ip);
  const dlqOnReject = raw.dlq_on_reject === undefined ? false : Boolean(raw.dlq_on_reject);

  let sinks: string[] | undefined;
  if (raw.sinks !== undefined) {
    if (!Array.isArray(raw.sinks) || !raw.sinks.every((s) => typeof s === "string")) {
      throw new Error(`sources[${index}].sinks must be an array of sink names`);
    }
    for (const sinkName of raw.sinks) {
      if (knownSinks.size > 0 && !knownSinks.has(sinkName)) {
        throw new Error(`sources[${index}] ("${id}") references unknown sink "${sinkName}"`);
      }
    }
    sinks = [...raw.sinks];
  }

  return {
    id,
    writeKey,
    allowedOrigins,
    unplannedMode: unplannedModeRaw as UnplannedMode,
    piiAction: piiActionRaw as PiiAction,
    keepIp,
    dlqOnReject,
    ...(sinks !== undefined ? { sinks } : {}),
  };
}

export function parseSources(
  yamlText: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SourcesDocument {
  const doc = parseYaml(yamlText) as unknown;
  if (!isRecord(doc)) {
    throw new Error("sources file must be a YAML mapping");
  }

  const sinks: SinkConfig[] = [];
  const sinkNames = new Set<string>();
  if (doc.sinks !== undefined) {
    if (!Array.isArray(doc.sinks)) {
      throw new Error("sinks must be an array");
    }
    for (let i = 0; i < doc.sinks.length; i++) {
      const sink = parseSinkConfig(doc.sinks[i], i);
      if (sinkNames.has(sink.name)) {
        throw new Error(`duplicate sink name "${sink.name}"`);
      }
      sinkNames.add(sink.name);
      sinks.push(sink);
    }
  }

  if (!Array.isArray(doc.sources)) {
    throw new Error("sources must be an array");
  }
  const sources: SourceConfig[] = [];
  const sourceIds = new Set<string>();
  for (let i = 0; i < doc.sources.length; i++) {
    const source = parseSourceConfig(doc.sources[i], i, env, sinkNames);
    if (sourceIds.has(source.id)) {
      throw new Error(`duplicate source id "${source.id}"`);
    }
    sourceIds.add(source.id);
    sources.push(source);
  }

  return { sources, sinks };
}

export function loadSources(
  filePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SourcesDocument {
  return parseSources(readFileSync(filePath, "utf8"), env);
}
