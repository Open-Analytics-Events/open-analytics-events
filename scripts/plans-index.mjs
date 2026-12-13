#!/usr/bin/env node
// Regenerates docs/plans/INDEX.md from docs/plans/PLAN-*.md, and shows what is still open.
// Usage: node scripts/plans-index.mjs [--check | --open]
//        (`just plans-index` writes, `just plans-check` fails when stale or invalid,
//        `just plans-open` prints the open plans in order)
// Front matter: name, title, milestone (M<n>), status, status_updated, depends_on ([PLAN-05, PLAN-23#3];
// `#3`: up to step 3), optional effort. A step that needs more carries a `**Needs:** PLAN-NN#S` line.
// Side effects: the default mode overwrites docs/plans/INDEX.md; the other modes are read-only.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const STATUSES = [
  "draft",
  "ready",
  "in-progress",
  "complete",
  "deferred",
  "superseded",
  "abandoned",
  "unknown",
];
const CLOSED = ["complete", "superseded", "abandoned", "deferred"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MILESTONE = /^M\d+$/;
const REF = /^PLAN-\d+(#\d+)?$/;
const REFS = /PLAN-\d+(#\d+)?/g;

export function parseFrontMatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return null;
  const entries = match[1].split("\n").filter((line) => line.includes(":"));
  return Object.fromEntries(
    entries.map((line) => {
      const i = line.indexOf(":");
      return [
        line.slice(0, i).trim(),
        line
          .slice(i + 1)
          .trim()
          .replace(/^"(.*)"$/, "$1"),
      ];
    }),
  );
}

export const parseList = (value) =>
  (value ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

const section = (text, title) => text.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";

/** Steps of a plan: number, title, done (from the checklist), needed refs and unticked checks. */
export function parseSteps(text) {
  const done = new Set(
    [...section(text, "Implementation checklist").matchAll(/^- \[x\] Step (\d+)/gm)].map((m) =>
      Number(m[1]),
    ),
  );
  return text
    .split(/^### Step /m)
    .slice(1)
    .map((chunk) => {
      const [, number, title] = /^(\d+) — (.*)/.exec(chunk) ?? [];
      const body = chunk.split("\n## ")[0];
      const unticked = [...body.matchAll(/^- \[ \] (.*)$/gm)].map((m) => m[1]);
      return {
        number: Number(number),
        title,
        done: done.has(Number(number)),
        needs: /^\*\*Needs:\*\* (.*)$/m.exec(body)?.[1].match(REFS) ?? [],
        checks: unticked,
      };
    });
}

export function loadPlans(dir) {
  const files = existsSync(dir) ? readdirSync(dir) : [];
  return files
    .filter((f) => /^PLAN-.*\.md$/.test(f))
    .map((file) => {
      const text = readFileSync(join(dir, file), "utf8");
      return { file, text, fm: parseFrontMatter(text), steps: parseSteps(text) };
    });
}

/** The entries of a plan's "Open questions" section, ignoring an empty section or a "None yet." line. */
const openQuestions = (text) =>
  section(text, "Open questions")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^none( yet)?\.?$/i.test(l));

/** Checks across plans: references, cycles and what each status promises. */
export function validateSet(plans) {
  const errors = [];
  const byName = new Map();
  for (const p of plans) {
    if (!p.fm?.name) continue;
    const other = byName.get(p.fm.name);
    if (other) errors.push(`${p.file}: name '${p.fm.name}' is already used by ${other.file}`);
    else byName.set(p.fm.name, p);
  }
  for (const p of plans) {
    const refs = [...parseList(p.fm?.depends_on), ...p.steps.flatMap((s) => s.needs)];
    for (const ref of refs) {
      const [name, step] = ref.split("#");
      const target = byName.get(name);
      if (!target) errors.push(`${p.file}: unknown dependency '${ref}'`);
      else if (step && !target.steps.some((s) => s.number === Number(step)))
        errors.push(`${p.file}: '${ref}' names a missing step`);
    }
    if (p.steps.some((s) => !s.number))
      errors.push(`${p.file}: a step heading is not '### Step N — Title'`);
    for (const s of p.steps)
      if (s.done && s.checks.length)
        errors.push(`${p.file}: step ${s.number} is ticked but has an open check`);
    if (p.fm?.status === "draft" && p.steps.some((s) => s.done))
      errors.push(`${p.file}: a draft plan has a ticked step`);
    if (p.fm?.status === "ready" && /^\|.*\*\*Proposed\*\*/m.test(p.text))
      errors.push(`${p.file}: a ready plan must not have Proposed rows`);
    if (p.fm?.status === "ready" && openQuestions(p.text).length)
      errors.push(`${p.file}: a ready plan must not have open questions`);
    if (p.fm?.status === "ready" && p.steps.some((s) => s.done))
      errors.push(`${p.file}: a ready plan has a ticked step; set it in-progress`);
    if (p.fm?.status === "complete" && (!p.steps.length || p.steps.some((s) => !s.done)))
      errors.push(`${p.file}: a complete plan must have steps, all of them ticked`);
  }
  const state = new Map();
  const visit = (name, path) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "open")
      return void errors.push(
        `circular dependency: ${[...path.slice(path.indexOf(name)), name].join(" > ")}`,
      );
    state.set(name, "open");
    for (const ref of parseList(byName.get(name)?.fm?.depends_on))
      visit(ref.split("#")[0], [...path, name]);
    state.set(name, "done");
  };
  for (const name of byName.keys()) visit(name, []);
  return errors;
}

export function validatePlan(file, fm) {
  if (!fm) return [`${file}: missing front matter`];
  const errors = [];
  const bad = (message) => errors.push(`${file}: ${message}`);
  if (!fm.name || !file.startsWith(`${fm.name}-`))
    bad(`name '${fm.name}' does not match the file name`);
  if (!fm.title) bad("missing title");
  if (!STATUSES.includes(fm.status)) bad(`bad status '${fm.status}'`);
  if (!(fm.status === "unknown" && !fm.status_updated) && !DATE.test(fm.status_updated ?? ""))
    bad(`bad status_updated '${fm.status_updated}'`);
  if (!CLOSED.includes(fm.status) || fm.milestone) {
    if (!MILESTONE.test(fm.milestone ?? "")) bad(`bad milestone '${fm.milestone}' (M<n>)`);
  }
  if (!CLOSED.includes(fm.status) || fm.depends_on) {
    if (!/^\[.*\]$/.test(fm.depends_on ?? "")) bad("missing depends_on list, [] when none");
  }
  for (const ref of parseList(fm.depends_on)) if (!REF.test(ref)) bad(`bad dependency '${ref}'`);
  return errors;
}

const byNumber = (a, b) => a.file.localeCompare(b.file, "en", { numeric: true });
export const openPlans = (plans) =>
  plans.filter((p) => !CLOSED.includes(p.fm.status)).sort(byNumber);
const cell = (value) => String(value || "–").replace(/\|/g, "\\|");
const link = (p) => `[${p.fm.name}](${p.file})`;
const row = (cells) => `| ${cells.join(" | ")} |`;

export function renderIndex(plans) {
  const open = openPlans(plans);
  return [
    "# Plans index",
    "",
    "Generated by `just plans-index` from each plan's front matter; `just plans-check` fails when it is stale. Order and milestones: [roadmap](ROADMAP.md).",
    "",
    `Status values: ${STATUSES.map((s) => `\`${s}\``).join(", ")}.`,
    "",
    "## Open plans",
    "",
    row(["Name", "Title", "Milestone", "Status", "Updated"]),
    "|---|---|---|---|---|",
    ...open.map((p) =>
      row([
        link(p),
        cell(p.fm.title),
        cell(p.fm.milestone),
        p.fm.status,
        cell(p.fm.status_updated),
      ]),
    ),
    "",
    "## All plans",
    "",
    row(["Name", "Title", "Milestone", "Status", "Updated"]),
    "|---|---|---|---|---|",
    ...[...plans]
      .sort(byNumber)
      .map((p) =>
        row([
          link(p),
          cell(p.fm.title),
          cell(p.fm.milestone),
          p.fm.status,
          cell(p.fm.status_updated),
        ]),
      ),
    "",
  ].join("\n");
}

async function main(mode) {
  if (mode && !["--check", "--open"].includes(mode))
    throw new Error("Usage: node scripts/plans-index.mjs [--check | --open]");
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../docs/plans");
  // The plans are kept out of the public repository.
  if (mode === "--check" && !existsSync(dir)) {
    console.log("Plans index skipped (no docs/plans)");
    return;
  }
  const plans = loadPlans(dir);
  const errors = plans.flatMap((p) => validatePlan(p.file, p.fm));
  if (!errors.length) errors.push(...validateSet(plans));
  if (errors.length) throw new Error(errors.join("\n"));
  if (mode === "--open") {
    for (const { fm } of openPlans(plans)) console.log([fm.name, fm.status, fm.title].join("  "));
    return;
  }
  const path = join(dir, "INDEX.md");
  const next = renderIndex(plans);
  if (mode !== "--check") writeFileSync(path, next);
  else if (!existsSync(path) || readFileSync(path, "utf8") !== next)
    throw new Error("docs/plans/INDEX.md is stale; run `just plans-index`");
  console.log(
    mode
      ? `Plans index OK (${plans.length} plans)`
      : `wrote docs/plans/INDEX.md (${plans.length} plans, ${openPlans(plans).length} open)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
