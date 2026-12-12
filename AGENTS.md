# OAE: instructions for agents

OAE (Open Analytics Events) is an open format and transport for product analytics events, backed by a library ecosystem.

## Start here

1. Read `work/.agent-context.md` if it exists: it says where work stopped.
2. Read `docs/plans/ROADMAP.md`: horizons, milestones and the order of plans.
3. Take the first plan in the current milestone that is not `complete` and whose `depends_on` are complete (`just plans-open` lists them in order).
4. Read that whole plan, and the parts of the spec it needs, before changing anything.

The skills `new-plan` and `implement-plan` (in `.claude/skills/`) walk through creating and implementing a plan; these instructions win over them.

Work only on `ready` or `in-progress` plans. A `draft` plan is not reviewed: do not start it. Do not start a new milestone.

## Which document wins

1. The owner's instructions in the session.
2. The roadmap and the plans.
3. The engineering spec in `docs/` ("OAE-spec.md"): authoritative for the format and server behaviour.

The roadmap lists the parts of the spec that are replaced, including its task list and working rules. Do not follow those.

## Implementing a plan

- Do the steps in order, one at a time. Set the plan's `status: in-progress` when you start, and keep `status_updated` current.
- Where behaviour can be tested, write the tests in the same step as the code, preferably first.
- A step is done only when every **Verification** item has been run and passes. Then tick its items and its line in `## Implementation checklist`, and run `just plans-index` (it derives `docs/plans/INDEX.md`; `just plans-check` fails when stale).
- If a check cannot be run, leave it unticked and say why. Never weaken, skip or delete a test to make it pass.
- Add a dated line to `CHANGELOG.md` for each step (once PLAN-01 has created it).
- Keep a short log of the session in `work/tmp/logs/PLAN-NN.log` as you go.
- When all steps are done, run `just verify` (from PLAN-01 on). Only when it passes, set the plan to `status: complete`.
- **Stop after each plan.** Report and wait for the owner's check before starting the next one.

## Code comments

A comment explains the code to a reader who has only the code: what it does that is not obvious, and why. Do not refer to plans, plan steps or sessions (`PLAN-12`, "step 3", "review fix"); state the reason itself. Stable references are fine: spec rule ids (`CE-id`) and ADRs. Test names and descriptions follow the same rule.

## When something is open or looks wrong

**Stop and ask** if it concerns any of these:

- the wire format, schemas, TCK rules or a public library API;
- security, privacy or personal data;
- a new dependency, or a different one from the plan's;
- a conflict between plans, or between a plan and the spec;
- anything outward-facing or hard to undo.

Otherwise pick the simplest option, record it in `docs/OPEN_QUESTIONS.md` (create it if missing), carry on and mention it in your report. In doubt, ask.

While waiting, you may continue with steps that do not depend on the answer.

## Boundaries

- **Local git only.** Read history and diffs freely; commit only when the owner asks; never push. `docs/` and `spec/` are not versioned for now, so there is no undo there. Everywhere: edit with care and delete nothing you did not create.
- Publish nothing (npm, Maven Central, web).
- No real secrets or personal data in the repository; tests use made-up values.
- Original text, schemas and tests only. Package names must not use the Segment mark.

## Tools

- Use `just` recipes first (`just --list`); add a recipe for a check you repeat.
- Use `rg` instead of `grep` and `fd` instead of `find`.
- Toolchains: Node and pnpm through mise, Java through SDKMAN. TypeScript uses `pnpm`, Java uses `./mvnw`.
- Add dependencies at their latest stable version unless the plan names one.

## Work directory

`work/` holds everything temporary and is never committed. Do not use the system temp directory or a session scratchpad.

- `work/tmp/`: logs, scratch files, downloads. Write long command output to a file here, then search it; do not filter it in the pipe.
- `work/out/`: generated results worth keeping.
- `work/.agent-context.md`: the handover note. Update it after each step and before you stop: current plan and step, what is blocked, what to do next. Keep it short; plan files remain the record of progress.

## Communication

Be short and precise. Create no summary or report documents unless asked.

The report after a plan, in the chat: what was done, what was verified and how, what was not, choices recorded in `docs/OPEN_QUESTIONS.md`, and what needs the owner.
