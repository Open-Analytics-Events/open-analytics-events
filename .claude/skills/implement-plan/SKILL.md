---
name: implement-plan
description: "Implement a PLAN document step by step, marking progress as you go."
---

Implement a PLAN document step by step, marking progress as you go.

## Arguments

If the argument placeholder below was not filled in (agents other than Claude Code), take the arguments from the text of the request.

$ARGUMENTS is the plan identifier: a number (e.g. `1`), a filename (e.g. `PLAN-01`) or a partial name (e.g. `foundation`). If no identifier is given, take the plan `just plans-open` lists first that is not `complete` and whose `depends_on` are complete. If ambiguous, list matches and ask which one.

## Steps

1. **Load context**
   - Read `AGENTS.md` for the working rules (it wins over this skill).
   - Read `docs/plans/ROADMAP.md`, then the plan in full, then the parts of the spec it needs before changing anything.
   - Run `just --list` (or read the `Justfile`) to know which recipes exist before doing anything by hand.
   - Write command output to `work/tmp/`, and the session log to `work/tmp/logs/PLAN-NN.log` as you go.

2. **Check the plan may start**
   - A `draft` plan is not reviewed: do not start it.
   - Check `depends_on` is met. If not, say so and stop.
   - State the current status and the remaining steps to the owner before starting.

3. **Implement each incomplete step in order**

   For each step:

   a. Announce: "Starting Step N — <title>", and set the plan's `status: in-progress` if it is not yet.

   b. Read all files the step will modify before touching them.

   c. Write the tests in the same step as the code, preferably first. Tests use made-up values only.

   d. Run verification with `just` recipes wherever one exists. If the step needs a check with no recipe, do the ad-hoc command and report that a recipe is missing so one can be added.

   e. Before marking the step done, run the targeted tests and format checks for what the step touched, not the full `just verify` (that runs once, after the last step). Never weaken, skip or delete a test to make it pass: fix the code, or leave the check unticked and say why.

   f. Update the documentation the change makes stale, and add a dated line to `CHANGELOG.md` for this step.

   g. Only after every **Verification** item has run and passes: tick the step's items and its line in `## Implementation checklist`, keep `status_updated` current, and run `just plans-index`.

   h. **Local git only.** Commit only when the owner asks; never push.

   i. Announce: "Step N complete — <definition of done>".

4. **After all steps complete**
   - Confirm `## Implementation checklist` is fully ticked.
   - Run `just verify`. Only when it passes, set `status: complete`, update `status_updated`, and run `just plans-index`.
   - Clean up: stop anything started, and remove temporary files that are not worth keeping in `work/`.
   - **Stop.** Report and wait for the owner's check before starting the next plan.

5. **Report**: what was done, what was verified and how, what was not, choices recorded in `docs/OPEN_QUESTIONS.md`, missing `just` recipes, and what needs the owner.

## Constraints

- Never skip a step's verification before marking it done
- Never modify files outside the plan's stated scope without flagging it first
- If a step's instructions are ambiguous or conflict with the spec, follow `AGENTS.md` ("When something is open or looks wrong")
- If a test fails, diagnose and fix the root cause; do not disable the test
- Never leave documentation out of sync with the behaviour a step introduces
- Never mark a step or the plan complete while `just verify` is red
