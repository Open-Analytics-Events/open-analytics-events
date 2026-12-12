---
name: new-plan
description: "Create a new PLAN document for the OAE project."
---

Create a new PLAN document for the OAE project.

## Arguments

If the argument placeholder below was not filled in (agents other than Claude Code), take the arguments from the text of the request.

$ARGUMENTS is the plan title (e.g. "Java client" or "Tracking plan lint").
If no title is given, ask for one before proceeding.

## Steps

1. Read `AGENTS.md`, `docs/plans/ROADMAP.md`, `docs/plans/INDEX.md` (`just plans-open` shows what is open) and the parts of `docs/OAE-spec.md` that apply. Read `docs/OPEN_QUESTIONS.md` for decisions still pending.

2. Determine the next plan number: one above the highest existing `docs/plans/PLAN-*.md`, zero-padded to two digits. Determine the milestone from the roadmap; do not add a milestone.

3. Determine the filename slug from the title: lowercase, words separated by hyphens, no special characters.

4. Draft the full PLAN document following this structure exactly:

```
---
name: PLAN-NN
title: <Title>
milestone: M<n>
status: draft
status_updated: <today, YYYY-MM-DD>
effort: <active work time estimate>
depends_on: [<PLAN-NN or PLAN-NN#step>, ...]
---

# PLAN-NN: <Title>

**Goal:** <one sentence>

**Why this matters:** <justification>

**Scope:** <modules, files or systems touched>

**Depends on:** <other PLAN numbers or external preconditions; "Nothing" if standalone>

## Key decisions

| Decision | Choice | Rationale |
|---|---|---|
| ... | ... | <whose decision, and the date when it is the owner's> |

## Incremental steps

### Step 1 — <verb phrase>

**Change:** <what to do, with file paths>

**Verification:**
- [ ] <concrete, checkable item; write "(manual)" only when the agent cannot run it>

**Definition of done:** <one sentence>

## Implementation checklist

- [ ] Step 1: <summary>
```

5. Before writing the file:
   - Confirm each step is independently verifiable, and that its tests are written in the same step as its code.
   - Check `Depends on:` is accurate against existing PLANs. A step that needs another plan only from that point on carries a `**Needs:** PLAN-NN#S` line.
   - Confirm `Key decisions` captures non-obvious choices, and who made them.
   - Stop and ask if the plan changes the wire format, schemas, TCK rules, a public library API, security or privacy, dependencies, or anything outward-facing. Record simple choices in `docs/OPEN_QUESTIONS.md` and mention them.

6. Write the file to `docs/plans/PLAN-NN-<slug>.md`, add it to its milestone row in `docs/plans/ROADMAP.md` (row order is the order of work), then run `just plans-index` and `just plans-check`. A new plan is `draft`; it becomes `ready` after review with the owner. A `ready` plan must have no open questions and no ticked step.

7. Output a one-paragraph summary and flag any open questions needing input before implementation can start.
