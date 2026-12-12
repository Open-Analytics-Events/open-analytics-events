import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slug } from "@openanalyticsevents/server-core";
import { loadPlan, schemaUri } from "./plan.ts";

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

/**
 * Adds sha256 hashes for new published schema versions (core + non-draft planned events).
 * Never rewrites an existing entry in `registry.lock` (Rule 4).
 */
export function lockRegistry(registryDir: string): LockResult {
  const plan = loadPlan(registryDir);
  const existing = readLock(registryDir);
  const next: RegistryLock = { ...existing };
  const added: string[] = [];

  for (const call of CORE_CALLS) {
    const rel = `core/${call}/1.0.0.schema.json`;
    const full = join(registryDir, rel);
    if (!existsSync(full)) continue;
    const uri = schemaUri(plan.registry_base_url, rel);
    if (!(uri in next)) {
      next[uri] = sha256File(full);
      added.push(uri);
    }
  }

  for (const ev of plan.events) {
    const slugResult = slug(ev.name);
    if (!slugResult.ok) {
      throw new Error(`Invalid event name "${ev.name}": ${slugResult.code}`);
    }
    const evSlug = slugResult.value;
    for (const ver of ev.versions) {
      if (ver.status === "draft") continue;
      const rel = `events/${ev.call}/${evSlug}/${ver.version}.schema.json`;
      const full = join(registryDir, rel);
      if (!existsSync(full)) {
        throw new Error(`Missing schema file for ${ev.name} ${ver.version}: ${rel}`);
      }
      const uri = schemaUri(plan.registry_base_url, rel);
      if (!(uri in next)) {
        next[uri] = sha256File(full);
        added.push(uri);
      }
    }
  }

  writeLock(registryDir, next);
  return { added, lock: next };
}
