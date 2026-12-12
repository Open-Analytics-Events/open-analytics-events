// Tests for scripts/plans-index.mjs; run with `just test-scripts`. Side effects: none.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  openPlans,
  parseFrontMatter,
  parseSteps,
  renderIndex,
  validatePlan,
  validateSet,
} from "./plans-index.mjs";

const plan = (status, extra = "", n = "02") => {
  const file = `PLAN-${n}-x.md`;
  return {
    file,
    fm: parseFrontMatter(
      `---\nname: PLAN-${n}\ntitle: A | B\nstatus: ${status}\nstatus_updated: 2026-01-02\n${/^milestone:/m.test(extra) ? "" : "milestone: M1\n"}${/^depends_on:/m.test(extra) ? "" : "depends_on: []\n"}${extra}---\n`,
    ),
  };
};
const errors = (p) => validatePlan(p.file, p.fm).join("\n");

test("front matter is required and parsed", () => {
  assert.equal(parseFrontMatter("# no front matter"), null);
  assert.match(validatePlan("PLAN-01-x.md", null)[0], /missing front matter/);
  assert.deepEqual(parseFrontMatter('---\nname: PLAN-01\ntitle: "A: B"\n---\n'), {
    name: "PLAN-01",
    title: "A: B",
  });
});

test("status and date rules", () => {
  assert.equal(errors(plan("draft")), "");
  assert.equal(errors(plan("in-progress")), "");
  assert.match(errors(plan("bogus")), /bad status/);
  assert.match(errors(plan("ready", "status_updated: yesterday\n")), /bad status_updated/);
  const unknown = {
    name: "PLAN-01",
    title: "t",
    status: "unknown",
    milestone: "M1",
    depends_on: "[]",
  };
  assert.deepEqual(validatePlan("PLAN-01-x.md", unknown), []);
  assert.equal(validatePlan("PLAN-01-x.md", { ...unknown, status: "draft" }).length, 1);
});

test("an open plan needs a milestone and a dependency list", () => {
  assert.match(errors(plan("draft", "milestone: first\n")), /bad milestone/);
  assert.match(errors(plan("ready", "depends_on: PLAN-01\n")), /depends_on/);
  assert.match(errors(plan("ready", "depends_on: [one]\n")), /bad dependency/);
  assert.equal(errors(plan("ready", "depends_on: [PLAN-01, PLAN-02#3]\n")), "");
});

test("a closed plan may drop the milestone and dependencies", () => {
  assert.equal(errors(plan("complete", "milestone: M1\n")), "");
  assert.match(errors(plan("complete", "milestone: one\n")), /bad milestone/);
  assert.deepEqual(
    validatePlan("PLAN-02-x.md", {
      name: "PLAN-02",
      title: "t",
      status: "complete",
      status_updated: "2026-01-02",
    }),
    [],
  );
});

test("the name matches the file", () => {
  assert.equal(errors(plan("ready")), "");
  assert.match(errors({ ...plan("ready"), file: "PLAN-03-x.md" }), /does not match the file name/);
});

/** A one-step plan; `checklist` replaces its `- [ ] Step 1` line. */
const make = (n, status, deps, body = "", checklist = "- [ ] Step 1: A") => {
  const text = `---\nname: PLAN-${n}\ntitle: t\nstatus: ${status}\nstatus_updated: 2026-01-02\nmilestone: M1\ndepends_on: [${deps}]\n---\n\n### Step 1 — A\n${body}\n## Implementation checklist\n\n${checklist}\n`;
  return { file: `PLAN-${n}-x.md`, text, fm: parseFrontMatter(text), steps: parseSteps(text) };
};

test("steps read the checklist, Needs lines and unticked checks", () => {
  const text =
    "---\nname: PLAN-01\n---\n\n### Step 1 — One\n\n**Verification:**\n- [x] a\n- [ ] b\n\n### Step 2 — Two\n\n**Needs:** PLAN-09#2\n\n## Implementation checklist\n\n- [x] Step 1: One\n- [ ] Step 2: Two\n";
  assert.deepEqual(parseSteps(text), [
    { number: 1, title: "One", done: true, needs: [], checks: ["b"] },
    { number: 2, title: "Two", done: false, needs: ["PLAN-09#2"], checks: [] },
  ]);
});

test("references and cycles are checked across plans", () => {
  const all = (...plans) => validateSet(plans).join("\n");
  assert.equal(
    all(make("01", "in-progress", "", "", "- [x] Step 1: A\n"), make("02", "ready", "PLAN-01#1")),
    "",
  );
  assert.match(all(make("01", "draft", "PLAN-09")), /unknown dependency/);
  assert.match(all(make("01", "draft", ""), make("02", "draft", "PLAN-01#4")), /missing step/);
  assert.match(all(make("01", "draft", "", "**Needs:** PLAN-09\n")), /unknown dependency/);
  assert.match(
    all(make("01", "draft", "PLAN-02"), make("02", "draft", "PLAN-01")),
    /circular dependency/,
  );
});

test("what each status promises", () => {
  const all = (...plans) => validateSet(plans).join("\n");
  const ticked = "- [x] Step 1: A\n";
  assert.match(all(make("01", "draft", "", "", ticked)), /draft plan has a ticked step/);
  assert.match(all(make("01", "ready", "", "", ticked)), /set it in-progress/);
  assert.match(all(make("01", "ready", "", "| A | B | **Proposed** |\n")), /Proposed/);
  assert.match(
    all(make("01", "ready", "", "\n## Open questions\n\nWho sends sessionId?\n")),
    /open questions/,
  );
  assert.equal(all(make("01", "ready", "", "\n## Open questions\n\nNone yet.\n")), "");
  assert.equal(all(make("01", "in-progress", "", "", ticked)), "");
  assert.match(all(make("01", "complete", "", "")), /complete plan must have steps/);
  assert.match(
    all(make("01", "in-progress", "", "- [ ] open check\n", ticked)),
    /step 1 is ticked but has an open check/,
  );
  assert.equal(all(make("01", "complete", "", "- [x] done check\n", ticked)), "");
});

test("duplicate names, malformed step headings and step-less complete plans are rejected", () => {
  const one = make("01", "draft", "");
  assert.match(
    validateSet([one, { ...one, file: "PLAN-01-y.md" }]).join("\n"),
    /PLAN-01-y.md: name 'PLAN-01' is already used by PLAN-01-x.md/,
  );
  const hyphen = { ...one, steps: parseSteps("### Step 1 - A\n") };
  assert.match(validateSet([hyphen]).join("\n"), /step heading/);
  const empty = { ...make("01", "complete", ""), steps: [] };
  assert.match(validateSet([empty]).join("\n"), /complete plan must have steps/);
});

test("index lists open plans in number order and escapes pipes", () => {
  const plans = [plan("draft", "", "10"), plan("complete", "", "03"), plan("draft", "", "9")];
  assert.deepEqual(
    openPlans(plans).map((p) => p.fm.name),
    ["PLAN-9", "PLAN-10"],
  );
  const out = renderIndex(plans);
  assert.ok(out.includes("A \\| B"));
  assert.ok(out.includes("[PLAN-03](PLAN-03-x.md)"));
  assert.ok(out.indexOf("[PLAN-9]") < out.indexOf("[PLAN-10]"));
});
