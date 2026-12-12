import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { CoreCallType } from "@openanalyticsevents/server-core";

export type UnplannedMode = "enforce" | "quarantine" | "allow";
export type VersionStatus = "draft" | "active" | "deprecated" | "retired";

export interface PlanVersion {
  readonly version: string;
  readonly status: VersionStatus;
  readonly sunset?: string;
}

export interface PlanEvent {
  readonly name: string;
  readonly call: CoreCallType;
  readonly owner: string;
  readonly versions: readonly PlanVersion[];
}

export interface Plan {
  readonly profile: "oae/1";
  readonly type_prefix: string;
  readonly registry_base_url: string;
  readonly unplanned_mode: UnplannedMode;
  readonly events: readonly PlanEvent[];
}

export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const VALID_CALLS = new Set<string>(["identify", "track", "page", "screen", "group", "alias"]);
const VALID_MODES = new Set<string>(["enforce", "quarantine", "allow"]);
const VALID_STATUSES = new Set<string>(["draft", "active", "deprecated", "retired"]);
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function parseSemver(version: string): Semver {
  const m = SEMVER_RE.exec(version);
  if (!m) throw new Error(`Invalid semver version: ${version}`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function compareSemver(a: string, b: string): number {
  const sa = parseSemver(a);
  const sb = parseSemver(b);
  if (sa.major !== sb.major) return sa.major - sb.major;
  if (sa.minor !== sb.minor) return sa.minor - sb.minor;
  return sa.patch - sb.patch;
}

/**
 * Maps a registry-relative schema file path (e.g. `core/track/1.0.0.schema.json`)
 * to its published URI under `registry_base_url` (e.g. `https://.../core/track/1.0.0.json`).
 */
export function schemaUri(baseUrl: string, relPath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanRel = relPath.replace(/^\/+/, "").replace(/\.schema\.json$/, ".json");
  return `${cleanBase}/${cleanRel}`;
}

/**
 * Maps a published URI under `registry_base_url` back to its registry-relative file path.
 */
export function uriToRelPath(baseUrl: string, uri: string): string | undefined {
  const cleanBase = `${baseUrl.replace(/\/+$/, "")}/`;
  if (!uri.startsWith(cleanBase)) return undefined;
  const rest = uri.slice(cleanBase.length);
  if (!rest.endsWith(".json")) return undefined;
  return rest.endsWith(".schema.json") ? rest : `${rest.slice(0, -5)}.schema.json`;
}

export function parsePlan(yamlText: string): Plan {
  const raw = parseYaml(yamlText) as unknown;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("plan.yaml must be a YAML mapping");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.profile !== "oae/1") {
    throw new Error(`plan.yaml: unsupported profile "${String(obj.profile)}", expected "oae/1"`);
  }
  if (typeof obj.type_prefix !== "string" || obj.type_prefix.length === 0) {
    throw new Error("plan.yaml: type_prefix must be a non-empty string");
  }
  if (typeof obj.registry_base_url !== "string" || obj.registry_base_url.length === 0) {
    throw new Error("plan.yaml: registry_base_url must be a non-empty string");
  }
  const mode = obj.unplanned_mode ?? "quarantine";
  if (typeof mode !== "string" || !VALID_MODES.has(mode)) {
    throw new Error(`plan.yaml: invalid unplanned_mode "${String(mode)}"`);
  }
  const rawEvents = obj.events ?? [];
  if (!Array.isArray(rawEvents)) {
    throw new Error("plan.yaml: events must be a list");
  }
  const events: PlanEvent[] = rawEvents.map((ev: unknown, idx: number) => {
    if (ev === null || typeof ev !== "object" || Array.isArray(ev)) {
      throw new Error(`plan.yaml: events[${idx}] must be a mapping`);
    }
    const e = ev as Record<string, unknown>;
    if (typeof e.name !== "string" || e.name.length === 0) {
      throw new Error(`plan.yaml: events[${idx}].name must be a non-empty string`);
    }
    if (typeof e.call !== "string" || !VALID_CALLS.has(e.call)) {
      throw new Error(`plan.yaml: events[${idx}].call must be a valid call type`);
    }
    if (typeof e.owner !== "string" || e.owner.length === 0) {
      throw new Error(`plan.yaml: events[${idx}].owner must be a non-empty string`);
    }
    if (!Array.isArray(e.versions) || e.versions.length === 0) {
      throw new Error(`plan.yaml: events[${idx}].versions must be a non-empty list`);
    }
    const versions: PlanVersion[] = e.versions.map((ver: unknown, vIdx: number) => {
      if (ver === null || typeof ver !== "object" || Array.isArray(ver)) {
        throw new Error(`plan.yaml: events[${idx}].versions[${vIdx}] must be a mapping`);
      }
      const v = ver as Record<string, unknown>;
      if (typeof v.version !== "string") {
        throw new Error(`plan.yaml: events[${idx}].versions[${vIdx}].version must be a string`);
      }
      parseSemver(v.version);
      if (typeof v.status !== "string" || !VALID_STATUSES.has(v.status)) {
        throw new Error(`plan.yaml: events[${idx}].versions[${vIdx}].status is invalid`);
      }
      let sunset: string | undefined;
      if (v.sunset !== undefined) {
        if (typeof v.sunset === "string") {
          sunset = v.sunset;
        } else if (v.sunset instanceof Date) {
          sunset = v.sunset.toISOString().slice(0, 10);
        } else {
          throw new Error(`plan.yaml: events[${idx}].versions[${vIdx}].sunset must be YYYY-MM-DD`);
        }
        if (!isRealDate(sunset)) {
          throw new Error(`plan.yaml: events[${idx}].versions[${vIdx}].sunset must be YYYY-MM-DD`);
        }
      }
      return {
        version: v.version,
        status: v.status as VersionStatus,
        ...(sunset !== undefined ? { sunset } : {}),
      };
    });
    const seenVersions = new Set<string>();
    for (const v of versions) {
      if (seenVersions.has(v.version)) {
        throw new Error(`plan.yaml: events[${idx}] lists version ${v.version} twice`);
      }
      seenVersions.add(v.version);
    }
    return {
      name: e.name,
      call: e.call as CoreCallType,
      owner: e.owner,
      versions,
    };
  });

  return {
    profile: "oae/1",
    type_prefix: obj.type_prefix,
    registry_base_url: obj.registry_base_url.replace(/\/+$/, ""),
    unplanned_mode: mode as UnplannedMode,
    events,
  };
}

export function loadPlan(registryDir: string): Plan {
  const raw = readFileSync(join(registryDir, "plan.yaml"), "utf8");
  return parsePlan(raw);
}
