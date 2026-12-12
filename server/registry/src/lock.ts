import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slug } from "@openanalyticsevents/server-core";
import { loadPlan, schemaUri, uriToRelPath, type Plan } from "./plan.ts";

export const CORE_CALLS = ["identify", "track", "page", "screen", "group", "alias"] as const;

export type RegistryLock = Record<string, string>;

export function sha256File(filePath: string): string {
  const content = readFileSync(filePath);
  return createHash("sha256").update(content).digest("hex");
}

export function readLock(registryDir: string): RegistryLock {
  const lockPath = join(registryDir, "registry.lock");
  if (!existsSync(lockPath)) return {};
  const raw = JSON.parse(readFileSync(lockPath, "utf8")) as unknown;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("registry.lock must be a JSON object mapping URI to sha256 hex");
  }
  const lock: RegistryLock = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw new Error(`registry.lock: value for ${k} must be a string`);
    }
    lock[k] = v;
  }
  return lock;
}

export function writeLock(registryDir: string, lock: RegistryLock): void {
  const sorted = Object.fromEntries(
    Object.entries(lock).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  writeFileSync(join(registryDir, "registry.lock"), `${JSON.stringify(sorted, null, 2)}\n`);
}

export interface LockResult {
  readonly added: readonly string[];
  readonly lock: RegistryLock;
}

export interface SchemaFile {
  readonly rel: string;
  readonly uri: string;
}

/** An event schema is stored as `<version>.schema.json` or `<version>.json`; the URI is the same. */
function existingRel(registryDir: string, rel: string): string {
  if (existsSync(join(registryDir, rel))) return rel;
  const short = rel.replace(/\.schema\.json$/, ".json");
  return existsSync(join(registryDir, short)) ? short : rel;
}

/** Every published schema: the core schemas and each planned version that is not a draft. */
function publishedSchemas(registryDir: string, plan: Plan): SchemaFile[] {
  const rels = CORE_CALLS.map((call) => `core/${call}/1.0.0.schema.json`) as string[];
  for (const ev of plan.events) {
    const slugResult = slug(ev.name);
    if (!slugResult.ok) continue;
    for (const ver of ev.versions) {
      if (ver.status === "draft") continue;
      rels.push(
        existingRel(
          registryDir,
          `events/${ev.call}/${slugResult.value}/${ver.version}.schema.json`,
        ),
      );
    }
  }
  return rels.map((rel) => ({ rel, uri: schemaUri(plan.registry_base_url, rel) }));
}

export interface LockIssue {
  readonly path: string;
  readonly message: string;
}

/**
 * Rule 4: every published schema has a lock entry, and every locked file is still there and
 * unchanged, including versions that no longer validate anything.
 */
export function checkLock(registryDir: string, plan: Plan, lock: RegistryLock): LockIssue[] {
  const issues: LockIssue[] = [];
  for (const { rel, uri } of publishedSchemas(registryDir, plan)) {
    // A missing file is reported as a missing schema, not as a lock problem.
    if (!(uri in lock) && existsSync(join(registryDir, rel))) {
      issues.push({
        path: rel,
        message: `Published schema is not in registry.lock; run "oae registry lock"`,
      });
    }
  }
  for (const [uri, expectedHash] of Object.entries(lock)) {
    const locked = uriToRelPath(plan.registry_base_url, uri);
    if (!locked) {
      issues.push({
        path: "registry.lock",
        message: `Locked URI "${uri}" does not match registry_base_url "${plan.registry_base_url}"`,
      });
      continue;
    }
    const rel = existingRel(registryDir, locked);
    const full = join(registryDir, rel);
    if (!existsSync(full)) {
      issues.push({ path: rel, message: `Locked file missing: ${rel} (${uri})` });
      continue;
    }
    const actualHash = sha256File(full);
    if (actualHash !== expectedHash) {
      issues.push({
        path: rel,
        message: `Locked file changed: ${rel} (expected ${expectedHash}, got ${actualHash})`,
      });
    }
  }
  return issues;
}

/**
 * Adds sha256 hashes for new published schema versions (core + non-draft planned events).
 * Never rewrites an existing entry in `registry.lock` (Rule 4).
 */
export function lockRegistry(registryDir: string): LockResult {
  const plan = loadPlan(registryDir);
  const next: RegistryLock = { ...readLock(registryDir) };
  const added: string[] = [];

  for (const ev of plan.events) {
    const slugResult = slug(ev.name);
    if (!slugResult.ok) {
      throw new Error(`Invalid event name "${ev.name}": ${slugResult.code}`);
    }
  }

  for (const { rel, uri } of publishedSchemas(registryDir, plan)) {
    const full = join(registryDir, rel);
    if (!existsSync(full)) {
      if (rel.startsWith("core/")) continue;
      throw new Error(`Missing schema file: ${rel}`);
    }
    if (!(uri in next)) {
      next[uri] = sha256File(full);
      added.push(uri);
    }
  }

  writeLock(registryDir, next);
  return { added, lock: next };
}
