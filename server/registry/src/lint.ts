import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { slug } from "@openanalyticsevents/server-core";
import { createRegistryAjv } from "./ajv.ts";
import { actualBump, bumpSatisfies, requiredBump } from "./compat.ts";
import { CORE_CALLS, readLock, sha256File } from "./lock.ts";
import { compareSemver, loadPlan, schemaUri, uriToRelPath } from "./plan.ts";

export interface LintIssue {
  readonly rule: number;
  readonly severity: "error" | "warning";
  readonly path: string;
  readonly message: string;
}

export interface LintResult {
  readonly ok: boolean;
  readonly errors: readonly LintIssue[];
  readonly warnings: readonly LintIssue[];
}

const VALID_PII = new Set(["none", "pseudonymous", "direct"]);
const DIALECT = "https://json-schema.org/draft/2020-12/schema";

function hasCoreAllOf(schema: Record<string, unknown>, coreUri: string): boolean {
  const allOf = schema.allOf;
  if (!Array.isArray(allOf)) return false;
  return allOf.some(
    (entry) =>
      entry !== null &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).$ref === coreUri,
  );
}

/**
 * Lints a registry directory against Rules 1–5, 7 (errors) and Rule 6 (warning in P0).
 */
/** JSON pointers of every subschema annotated `x-oae-pii: direct`. */
function directAnnotations(node: unknown, pointer = ""): string[] {
  if (node === null || typeof node !== "object") return [];
  const own = (node as Record<string, unknown>)["x-oae-pii"] === "direct" ? [pointer] : [];
  return own.concat(
    Object.entries(node).flatMap(([key, value]) =>
      // These hold data, not subschemas.
      key === "const" || key === "enum" || key === "default" || key === "examples"
        ? []
        : directAnnotations(value, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`),
    ),
  );
}

export function lintRegistry(registryDir: string): LintResult {
  const errors: LintIssue[] = [];
  const warnings: LintIssue[] = [];

  let plan;
  try {
    plan = loadPlan(registryDir);
  } catch (err) {
    errors.push({
      rule: 1,
      severity: "error",
      path: "plan.yaml",
      message: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, errors, warnings };
  }

  // Rule 7: slug collisions between two registry names (and reserved slug `unplanned`).
  const seenSlugs = new Map<string, string>();
  const eventSlugs = new Map<string, string>();
  for (const ev of plan.events) {
    const slugResult = slug(ev.name);
    if (!slugResult.ok) {
      errors.push({
        rule: 7,
        severity: "error",
        path: "plan.yaml",
        message: `Event "${ev.name}": ${slugResult.code}`,
      });
      continue;
    }
    const evSlug = slugResult.value;
    if (evSlug === "unplanned") {
      errors.push({
        rule: 7,
        severity: "error",
        path: "plan.yaml",
        message: `Event "${ev.name}" produces reserved slug "unplanned"`,
      });
      continue;
    }
    const existing = seenSlugs.get(evSlug);
    if (existing !== undefined) {
      errors.push({
        rule: 7,
        severity: "error",
        path: "plan.yaml",
        message: `Slug collision: "${ev.name}" and "${existing}" both produce slug "${evSlug}"`,
      });
    } else {
      seenSlugs.set(evSlug, ev.name);
    }
    eventSlugs.set(ev.name, evSlug);
  }

  // Load all core schemas and planned event schemas.
  const draftRels = new Set<string>();
  const loadedSchemas: {
    rel: string;
    expectedUri: string;
    schema: Record<string, unknown>;
  }[] = [];
  const coreSchemas = new Map<string, { uri: string; schema: Record<string, unknown> }>();

  for (const call of CORE_CALLS) {
    const rel = `core/${call}/1.0.0.schema.json`;
    const full = join(registryDir, rel);
    if (!existsSync(full)) {
      errors.push({
        rule: 1,
        severity: "error",
        path: rel,
        message: `Missing core schema file: ${rel}`,
      });
      continue;
    }
    try {
      const schema = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
      const expectedUri = schemaUri(plan.registry_base_url, rel);
      coreSchemas.set(call, { uri: expectedUri, schema });
      loadedSchemas.push({ rel, expectedUri, schema });
    } catch (err) {
      errors.push({
        rule: 1,
        severity: "error",
        path: rel,
        message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  const eventSchemasByName = new Map<
    string,
    { version: string; rel: string; schema: Record<string, unknown> }[]
  >();

  for (const ev of plan.events) {
    const evSlug = eventSlugs.get(ev.name);
    if (!evSlug) continue;
    const versionsList: {
      version: string;
      rel: string;
      schema: Record<string, unknown>;
    }[] = [];

    for (const ver of ev.versions) {
      const rel = `events/${ev.call}/${evSlug}/${ver.version}.schema.json`;
      const full = join(registryDir, rel);
      if (!existsSync(full)) {
        errors.push({
          rule: 1,
          severity: "error",
          path: rel,
          message: `Missing event schema file: ${rel}`,
        });
        continue;
      }
      try {
        const schema = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
        const expectedUri = schemaUri(plan.registry_base_url, rel);
        loadedSchemas.push({ rel, expectedUri, schema });
        if (ver.status === "draft") draftRels.add(rel);
        versionsList.push({ version: ver.version, rel, schema });

        // Rule 3: planned event schema MUST allOf the core schema of its call.
        const coreUri = schemaUri(plan.registry_base_url, `core/${ev.call}/1.0.0.schema.json`);
        if (!hasCoreAllOf(schema, coreUri)) {
          errors.push({
            rule: 3,
            severity: "error",
            path: rel,
            message: `Planned event schema must include allOf: [{ $ref: "${coreUri}" }]`,
          });
        }

        // The collector protects only the keys of `properties`; anywhere else would publish raw.
        for (const pointer of directAnnotations(schema)) {
          if (/^\/properties\/properties\/properties\/[^/]+$/.test(pointer)) continue;
          errors.push({
            rule: 6,
            severity: "error",
            path: rel,
            message: `x-oae-pii "direct" at "${pointer}" is not supported: annotate a top-level property`,
          });
        }

        // Rule 6 (P1; warning in P0): properties.properties.* should carry x-oae-pii.
        const topProps = schema.properties as Record<string, unknown> | undefined;
        const evPropsSchema = topProps?.properties as Record<string, unknown> | undefined;
        const innerProps = evPropsSchema?.properties as Record<string, unknown> | undefined;
        if (innerProps && typeof innerProps === "object" && !Array.isArray(innerProps)) {
          for (const [propName, propDef] of Object.entries(innerProps)) {
            if (propDef === null || typeof propDef !== "object" || Array.isArray(propDef)) continue;
            const pii = (propDef as Record<string, unknown>)["x-oae-pii"];
            if (pii === undefined) {
              warnings.push({
                rule: 6,
                severity: "warning",
                path: rel,
                message: `Property "${propName}" is missing x-oae-pii (none | pseudonymous | direct)`,
              });
            } else if (typeof pii !== "string" || !VALID_PII.has(pii)) {
              errors.push({
                rule: 6,
                severity: "error",
                path: rel,
                message: `Property "${propName}" has invalid x-oae-pii "${String(pii)}"`,
              });
            } else if (pii === "direct") {
              const definition = propDef as Record<string, unknown>;
              const required = Array.isArray(evPropsSchema?.required)
                ? evPropsSchema.required.includes(propName)
                : false;
              if (
                definition.type !== "string" ||
                definition.format !== undefined ||
                definition.pattern !== undefined ||
                definition.enum !== undefined ||
                required
              ) {
                errors.push({
                  rule: 6,
                  severity: "error",
                  path: rel,
                  message: `Direct property "${propName}" must be an optional plain string without format, pattern, or enum`,
                });
              }
            }
          }
        }
      } catch (err) {
        errors.push({
          rule: 1,
          severity: "error",
          path: rel,
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    eventSchemasByName.set(ev.name, versionsList);
  }

  // Rule 2: $id MUST equal its URI under registry_base_url.
  // Rule 1: $schema must be 2020-12 and compile with Ajv 2020 strict mode + ajv-formats.
  const ajv = createRegistryAjv(loadedSchemas.map((s) => s.schema));

  // Add core schemas first so $refs resolve.
  for (const { rel, expectedUri, schema } of loadedSchemas) {
    if (schema.$schema !== DIALECT) {
      errors.push({
        rule: 1,
        severity: "error",
        path: rel,
        message: `$schema must be "${DIALECT}", got "${String(schema.$schema)}"`,
      });
    }
    if (schema.$id !== expectedUri) {
      errors.push({
        rule: 2,
        severity: "error",
        path: rel,
        message: `$id mismatch: expected "${expectedUri}", got "${String(schema.$id)}"`,
      });
    }
    if (rel.startsWith("core/")) {
      try {
        ajv.addSchema(schema);
      } catch (err) {
        errors.push({
          rule: 1,
          severity: "error",
          path: rel,
          message: `Ajv schema registration failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  for (const { rel, schema } of loadedSchemas) {
    try {
      ajv.compile(schema);
    } catch (err) {
      errors.push({
        rule: 1,
        severity: "error",
        path: rel,
        message: `Ajv strict compilation failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // Rule 4: Published files are immutable (registry.lock).
  try {
    const lock = readLock(registryDir);
    // A published (non-draft) schema without a lock entry is not yet protected.
    for (const { rel, expectedUri } of loadedSchemas) {
      if (!(expectedUri in lock) && !draftRels.has(rel)) {
        errors.push({
          rule: 4,
          severity: "error",
          path: rel,
          message: `Published schema is not in registry.lock; run "oae registry lock"`,
        });
      }
    }
    for (const [uri, expectedHash] of Object.entries(lock)) {
      const rel = uriToRelPath(plan.registry_base_url, uri);
      if (!rel) {
        errors.push({
          rule: 4,
          severity: "error",
          path: "registry.lock",
          message: `Locked URI "${uri}" does not match registry_base_url "${plan.registry_base_url}"`,
        });
        continue;
      }
      const full = join(registryDir, rel);
      if (!existsSync(full)) {
        errors.push({
          rule: 4,
          severity: "error",
          path: rel,
          message: `Locked file missing: ${rel} (${uri})`,
        });
        continue;
      }
      const actualHash = sha256File(full);
      if (actualHash !== expectedHash) {
        errors.push({
          rule: 4,
          severity: "error",
          path: rel,
          message: `Locked file changed: ${rel} (expected ${expectedHash}, got ${actualHash})`,
        });
      }
    }
  } catch (err) {
    errors.push({
      rule: 4,
      severity: "error",
      path: "registry.lock",
      message: err instanceof Error ? err.message : String(err),
    });
  }

  // Rule 5: Version bump rules.
  for (const [eventName, versions] of eventSchemasByName) {
    const sorted = [...versions].sort((a, b) => compareSemver(a.version, b.version));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const next = sorted[i]!;
      const req = requiredBump(prev.schema, next.schema);
      const act = actualBump(prev.version, next.version);
      if (!bumpSatisfies(act, req)) {
        errors.push({
          rule: 5,
          severity: "error",
          path: next.rel,
          message: `Event "${eventName}" bump ${prev.version} -> ${next.version} (${act}) is too small; change requires ${req}`,
        });
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}
