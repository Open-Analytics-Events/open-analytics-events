#!/usr/bin/env node
// Checks that every relative link in the given Markdown files or directories resolves.
// Usage: node scripts/links-check.mjs [<path>...]   (`just links-check`; default paths below)
// Absolute URLs, mailto links, bare `#anchors` and links in code are skipped; `file.md#anchor` checks the file only.
// Side effects: none.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PATHS = [
  "AGENTS.md",
  "README.md",
  "CHANGELOG.md",
  "docs",
  "spec",
  "clients",
  ".claude/skills",
];
const SKIPPED_DIRS = new Set(["node_modules", "target", "dist", "coverage"]);

/** Relative link targets in a Markdown text: [text](target) and ![alt](target). */
export function linkTargets(text) {
  const pattern = /!?\[[^\]]*\]\((<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\)/g;
  const prose = text.replace(/^ *```[\s\S]*?^ *```/gm, "").replace(/`[^`\n]*`/g, "");
  const targets = [...prose.matchAll(pattern)].map((m) => m[1].replace(/^<|>$/g, ""));
  return targets
    .filter((t) => !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(t))
    .map((t) => decodeURIComponent(t.split("#")[0]));
}

/** The broken relative links of one file. `exists` takes an absolute path. */
export function brokenLinks(file, text, exists = existsSync) {
  return linkTargets(text)
    .map((target) => ({ target, path: resolve(dirname(file), target) }))
    .filter(({ path }) => !exists(path))
    .map(({ target }) => `${file}: broken link '${target}'`);
}

export function markdownFiles(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isDirectory())
    return readdirSync(path)
      .filter((name) => !SKIPPED_DIRS.has(name))
      .sort()
      .flatMap((name) => markdownFiles(join(path, name)));
  return /\.md$/.test(path) ? [path] : [];
}

/** Runs the check over `paths` (default: DEFAULT_PATHS); prints the result and returns the exit code. */
export function check(paths = DEFAULT_PATHS, log = console.log, error = console.error) {
  const files = paths.flatMap(markdownFiles);
  const broken = files.flatMap((file) => brokenLinks(file, readFileSync(file, "utf8")));
  if (broken.length) {
    error(broken.join("\n"));
    return 1;
  }
  log(`Links OK (${files.length} Markdown files)`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  process.exitCode = check(args.length ? args : undefined);
}
