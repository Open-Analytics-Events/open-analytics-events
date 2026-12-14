#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { slug, typeFor } from "@openanalyticsevents/server-core";
import { diffSchemas } from "./compat.ts";
import { lintRegistry } from "./lint.ts";
import { lockRegistry } from "./lock.ts";
import { loadPlan } from "./plan.ts";

export interface CliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

export function runCli(argv: readonly string[], io: CliIo = DEFAULT_IO): number {
  const [group, cmd, ...rest] = argv;
  if (group !== "registry") {
    io.stderr("Usage: oae registry <lint|lock|slug|diff> [args]");
    return 2;
  }

  if (cmd === "lint") {
    const dir = resolve(rest[0] ?? "./registry");
    const result = lintRegistry(dir);
    for (const w of result.warnings) {
      io.stderr(`WARN  [rule ${w.rule}] ${w.path}: ${w.message}`);
    }
    for (const e of result.errors) {
      io.stderr(`ERROR [rule ${e.rule}] ${e.path}: ${e.message}`);
    }
    if (!result.ok) {
      io.stderr(
        `lint failed: ${result.errors.length} error(s), ${result.warnings.length} warning(s)`,
      );
      return 1;
    }
    io.stdout(`lint ok (${result.warnings.length} warning(s))`);
    return 0;
  }

  if (cmd === "lock") {
    const dir = resolve(rest[0] ?? "./registry");
    try {
      const { added } = lockRegistry(dir);
      if (added.length === 0) {
        io.stdout("registry.lock up to date (0 added)");
      } else {
        for (const uri of added) io.stdout(`locked: ${uri}`);
      }
      return 0;
    } catch (err) {
      io.stderr(`lock failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  if (cmd === "slug") {
    const name = rest[0];
    if (!name) {
      io.stderr(
        'Usage: oae registry slug "<name>" [--prefix <type_prefix>] [--dir <registry_dir>]',
      );
      return 2;
    }
    let typePrefix = "io.openanalyticsevents";
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === "--prefix" && rest[i + 1]) {
        typePrefix = rest[++i]!;
      } else if (rest[i] === "--dir" && rest[i + 1]) {
        const dir = resolve(rest[++i]!);
        try {
          typePrefix = loadPlan(dir).type_prefix;
        } catch (err) {
          io.stderr(`slug failed: ${err instanceof Error ? err.message : String(err)}`);
          return 1;
        }
      }
    }
    const slugResult = slug(name);
    if (!slugResult.ok) {
      io.stderr(`slug failed: ${slugResult.code}`);
      return 1;
    }
    const s = slugResult.value;
    const t = typeFor({ call: "track", typePrefix, planned: true, slug: s, major: 1 });
    io.stdout(`slug: ${s}`);
    io.stdout(`type: ${t}`);
    return 0;
  }

  if (cmd === "diff") {
    const [fileA, fileB] = rest;
    if (!fileA || !fileB) {
      io.stderr("Usage: oae registry diff <old-schema> <new-schema>");
      return 2;
    }
    try {
      const schemaA = JSON.parse(readFileSync(resolve(fileA), "utf8")) as unknown;
      const schemaB = JSON.parse(readFileSync(resolve(fileB), "utf8")) as unknown;
      io.stdout(diffSchemas(schemaA, schemaB));
      return 0;
    } catch (err) {
      io.stderr(`diff failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  io.stderr(`Unknown command: oae registry ${cmd ?? ""}`);
  return 2;
}

// A package manager starts the bin through a symlink, so compare real paths. argv[1] need not
// name a file (`node -e`, some process managers), and importing this module must not fail then.
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = runCli(process.argv.slice(2));
}
