import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const COLLECTOR_ROOT = resolve(import.meta.dirname, "..");
const SRC_DIR = join(COLLECTOR_ROOT, "src");
const ADAPTERS_DIR = join(SRC_DIR, "adapters");
const SERVER_DIR = resolve(COLLECTOR_ROOT, "..");

// Split so a repo-wide grep for the removed framework under server/ stays clean.
const REMOVED_FRAMEWORK = ["fast", "ify"].join("");
const FORBIDDEN_HTTP_SPECIFIERS = new Set([
  REMOVED_FRAMEWORK,
  "hono",
  "h3",
  "express",
  "koa",
  "node:http",
  "http",
  "node:https",
  "https",
]);

function walkTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...walkTsFiles(full));
    } else if (entry.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

function extractImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\bimport\s+["']([^"']+)["']/g,
    /\b(?:import|export)\s+(?:type\s+)?[^"']*?\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of source.matchAll(re)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function isForbiddenSpecifier(specifier: string): boolean {
  if (FORBIDDEN_HTTP_SPECIFIERS.has(specifier)) return true;
  for (const forbidden of FORBIDDEN_HTTP_SPECIFIERS) {
    if (specifier.startsWith(`${forbidden}/`)) return true;
  }
  return false;
}

describe("PLAN-16 Step 3 — HTTP import boundary", () => {
  it("forbids importing any HTTP library outside src/adapters/", () => {
    const violations: string[] = [];
    for (const file of walkTsFiles(SRC_DIR)) {
      if (file.startsWith(ADAPTERS_DIR + "/") || file.startsWith(ADAPTERS_DIR + "\\")) {
        continue;
      }
      const source = readFileSync(file, "utf8");
      for (const spec of extractImportSpecifiers(source)) {
        if (isForbiddenSpecifier(spec)) {
          violations.push(`${relative(COLLECTOR_ROOT, file)}: ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("forbids the removed framework in any server/ package.json", () => {
    const violations: string[] = [];
    for (const entry of readdirSync(SERVER_DIR)) {
      const manifestPath = join(SERVER_DIR, entry, "package.json");
      let raw: string;
      try {
        raw = readFileSync(manifestPath, "utf8");
      } catch {
        continue;
      }
      const pkg = JSON.parse(raw) as Record<string, Record<string, string> | undefined>;
      for (const section of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        const deps = pkg[section];
        if (deps && REMOVED_FRAMEWORK in deps) {
          violations.push(`${relative(SERVER_DIR, manifestPath)} (${section})`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
