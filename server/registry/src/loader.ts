import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ErrorObject, ValidateFunction } from "ajv";
import { slug, type CoreCallType } from "@openanalyticsevents/server-core";
import { createRegistryAjv } from "./ajv.ts";
import { checkLock, CORE_CALLS, readLock } from "./lock.ts";
import { compareSemver, loadPlan, parseSemver, schemaUri, type Plan } from "./plan.ts";

export interface LoadRegistryOptions {
  readonly allowDraft?: boolean;
}

export interface CoreValidationResult {
  readonly valid: boolean;
  readonly dataschema: string;
  readonly errors?: readonly ErrorObject[];
}

export interface RegistryPrivacyPolicy {
  /** Every one of these must be granted for the event to be published. */
  readonly consentCategories: readonly string[];
  readonly directProperties: readonly string[];
}

export type TrackValidationResult =
  | {
      readonly matched: true;
      readonly valid: true;
      readonly major: number;
      readonly version: string;
      readonly dataschema: string;
      readonly deprecated: boolean;
      readonly privacy: RegistryPrivacyPolicy;
    }
  | {
      readonly matched: true;
      readonly valid: false;
      readonly major: number;
      readonly version: string;
      readonly dataschema: string;
      readonly deprecated: boolean;
      readonly privacy: RegistryPrivacyPolicy;
      readonly errors: readonly ErrorObject[];
    }
  | {
      readonly matched: false;
    };

interface CompiledMajor {
  readonly major: number;
  readonly version: string;
  readonly status: "active" | "deprecated" | "draft";
  readonly sunset?: string;
  readonly dataschema: string;
  readonly privacy: RegistryPrivacyPolicy;
  readonly validate: ValidateFunction;
}

function privacyPolicy(schema: Record<string, unknown>): RegistryPrivacyPolicy {
  const consentCategory =
    typeof schema["x-oae-consent"] === "string" ? schema["x-oae-consent"] : undefined;
  const topProperties = schema.properties;
  const propertySchema =
    topProperties !== null && typeof topProperties === "object" && !Array.isArray(topProperties)
      ? (topProperties as Record<string, unknown>).properties
      : undefined;
  const properties =
    propertySchema !== null && typeof propertySchema === "object" && !Array.isArray(propertySchema)
      ? (propertySchema as Record<string, unknown>).properties
      : undefined;
  const directProperties: string[] = [];
  if (properties !== null && typeof properties === "object" && !Array.isArray(properties)) {
    for (const [name, definition] of Object.entries(properties)) {
      if (
        definition !== null &&
        typeof definition === "object" &&
        !Array.isArray(definition) &&
        (definition as Record<string, unknown>)["x-oae-pii"] === "direct"
      ) {
        directProperties.push(name);
      }
    }
  }
  return {
    consentCategories: consentCategory !== undefined ? [consentCategory] : [],
    directProperties,
  };
}

export interface CompiledRegistry {
  readonly plan: Plan;
  validateCore(call: CoreCallType, data: unknown): CoreValidationResult;
  validateTrack(eventSlug: string, data: unknown, now?: Date): TrackValidationResult;
}

function isPastSunset(sunset: string | undefined, now: Date): boolean {
  if (!sunset) return false;
  // Sunset date is YYYY-MM-DD; once UTC date is strictly after sunset, treat as retired.
  const today = now.toISOString().slice(0, 10);
  return today > sunset;
}

/**
 * Loads `plan.yaml`, all core schemas, and all usable planned event schemas from `registryDir`,
 * compiling every validator at load time with Ajv 2020 strict mode (Rule 1 & Rule 8).
 */
export function loadRegistry(
  registryDir: string,
  options: LoadRegistryOptions = {},
): CompiledRegistry {
  const allowDraft = options.allowDraft ?? false;
  const plan = loadPlan(registryDir);
  const lockIssues = checkLock(registryDir, plan, readLock(registryDir));
  if (lockIssues.length > 0) {
    const detail = lockIssues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    throw new Error(`registry.lock check failed: ${detail}`);
  }

  const coreRaw = new Map<CoreCallType, { uri: string; schema: Record<string, unknown> }>();
  const allSchemas: unknown[] = [];

  for (const call of CORE_CALLS) {
    const rel = `core/${call}/1.0.0.schema.json`;
    const full = join(registryDir, rel);
    if (!existsSync(full)) {
      throw new Error(`Missing core schema: ${rel}`);
    }
    const schema = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
    const uri = schemaUri(plan.registry_base_url, rel);
    coreRaw.set(call, { uri, schema });
    allSchemas.push(schema);
  }

  interface LoadedEventVersion {
    slug: string;
    call: CoreCallType;
    major: number;
    version: string;
    status: "active" | "deprecated" | "draft";
    sunset?: string;
    uri: string;
    schema: Record<string, unknown>;
  }

  const eventVersions: LoadedEventVersion[] = [];
  for (const ev of plan.events) {
    const slugResult = slug(ev.name);
    if (!slugResult.ok) {
      throw new Error(`Invalid event name "${ev.name}": ${slugResult.code}`);
    }
    const evSlug = slugResult.value;
    // Group by major, keeping only the highest listed version per major (spec: "Within one major
    // version only the highest listed version is used for validation").
    const byMajor = new Map<number, (typeof ev.versions)[number]>();
    for (const ver of ev.versions) {
      if (ver.status === "retired") continue;
      if (ver.status === "draft" && !allowDraft) continue;
      const major = parseSemver(ver.version).major;
      const current = byMajor.get(major);
      if (!current || compareSemver(ver.version, current.version) > 0) {
        byMajor.set(major, ver);
      }
    }

    for (const [major, ver] of byMajor) {
      const relSchema = `events/${ev.call}/${evSlug}/${ver.version}.schema.json`;
      const relJson = `events/${ev.call}/${evSlug}/${ver.version}.json`;
      const rel = existsSync(join(registryDir, relSchema)) ? relSchema : relJson;
      const full = join(registryDir, rel);
      if (!existsSync(full)) {
        throw new Error(`Missing event schema: ${relSchema}`);
      }
      const schema = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
      const uri =
        typeof schema.$id === "string" ? schema.$id : schemaUri(plan.registry_base_url, rel);
      eventVersions.push({
        slug: evSlug,
        call: ev.call,
        major,
        version: ver.version,
        status: ver.status as "active" | "deprecated" | "draft",
        ...(ver.sunset !== undefined ? { sunset: ver.sunset } : {}),
        uri,
        schema,
      });
      allSchemas.push(schema);
    }
  }

  const ajv = createRegistryAjv(allSchemas);

  // Add core schemas first so planned event `$ref`s resolve against them.
  const coreValidators = new Map<CoreCallType, { uri: string; validate: ValidateFunction }>();
  for (const [call, { uri, schema }] of coreRaw) {
    ajv.addSchema(schema);
    const validate = ajv.getSchema(uri) ?? ajv.compile(schema);
    coreValidators.set(call, { uri, validate });
  }

  const trackBySlug = new Map<string, CompiledMajor[]>();
  for (const ev of eventVersions) {
    const validate = ajv.compile(ev.schema);
    // Every planned schema is compiled (Rule 8), but only track events are resolved by slug.
    if (ev.call !== "track") continue;
    const list = trackBySlug.get(ev.slug) ?? [];
    list.push({
      major: ev.major,
      version: ev.version,
      status: ev.status,
      ...(ev.sunset !== undefined ? { sunset: ev.sunset } : {}),
      dataschema: ev.uri,
      privacy: privacyPolicy(ev.schema),
      validate,
    });
    trackBySlug.set(ev.slug, list);
  }

  // Order candidates per slug: active/draft newest major first, then deprecated newest major first.
  for (const list of trackBySlug.values()) {
    list.sort((a, b) => {
      const aActive = a.status === "deprecated" ? 1 : 0;
      const bActive = b.status === "deprecated" ? 1 : 0;
      if (aActive !== bActive) return aActive - bActive;
      return b.major - a.major;
    });
  }

  return {
    plan,
    validateCore(call: CoreCallType, data: unknown): CoreValidationResult {
      const entry = coreValidators.get(call);
      if (!entry) throw new Error(`No core validator for call: ${call}`);
      const ok = Boolean(entry.validate(data));
      return ok
        ? { valid: true, dataschema: entry.uri }
        : {
            valid: false,
            dataschema: entry.uri,
            errors: entry.validate.errors ?? [],
          };
    },
    validateTrack(eventSlug: string, data: unknown, now = new Date()): TrackValidationResult {
      const candidates = trackBySlug.get(eventSlug);
      if (!candidates || candidates.length === 0) return { matched: false };

      const usable = candidates.filter(
        (c) => c.status !== "deprecated" || !isPastSunset(c.sunset, now),
      );
      if (usable.length === 0) return { matched: false };

      let firstErrors: readonly ErrorObject[] = [];
      for (const candidate of usable) {
        if (candidate.validate(data)) {
          return {
            matched: true,
            valid: true,
            major: candidate.major,
            version: candidate.version,
            dataschema: candidate.dataschema,
            deprecated: candidate.status === "deprecated",
            privacy: candidate.privacy,
          };
        }
        if (firstErrors.length === 0) {
          firstErrors = candidate.validate.errors ?? [];
        }
      }
      const candidate = usable[0]!;
      // Which major a rejected event was written for is unknown, so it gets the rules of all of them.
      const consentCategories = new Set(usable.flatMap((major) => major.privacy.consentCategories));
      const directProperties = new Set(usable.flatMap((major) => major.privacy.directProperties));
      return {
        matched: true,
        valid: false,
        major: candidate.major,
        version: candidate.version,
        dataschema: candidate.dataschema,
        deprecated: candidate.status === "deprecated",
        privacy: {
          consentCategories: [...consentCategories],
          directProperties: [...directProperties],
        },
        errors: firstErrors,
      };
    },
  };
}
