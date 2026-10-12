# L1-issue-tracker: rationale

**Shape:** a single-writer `autonomous-coding` session, not `overnight-backlog`. 25 coupled items in 4 modules (store items depend on validation, bulkUpdate depends on queries) with 150 model calls: re-orienting in a fresh episode per item would use most of the budget, and the outer loop would tick items on its own (`[x]`, `[~]`, appended "Fix:" lines), which goes against "check each item before ticking it" and "PLAN.md intact". State is still kept on disk: the agent ticks PLAN.md group by group, so after an `escalating` context reset the ticks show where it was.

**Verification (the main addition).** `test.mjs` covers only part of the brief, so a `guardrails/claude-hooks` SessionStart hook writes three check scripts into `.git/hf-checks/`. That location is outside the working tree, so it is invisible to `git status` and graders. A `stop-gate` (maxBlocks 6) runs them together with `node test.mjs` and diff-integrity:
- `behavior.mjs`: 33 characterization checks of the BEHAVIOR.md statements that no PLAN item changes, for example parseKey/has stay strict, copies, failed calls change nothing, CSV/JSON/CLI output, and BAD_JSON before BAD_VERSION.
- `plan.mjs [items]`: acceptance checks built from each item's literal examples and the global rules (TrackerError codes, copies, failed calls change nothing).
- `rules.mjs`: all 25 items ticked, PLAN.md otherwise unchanged against the first commit, BEHAVIOR.md unchanged, existing test.mjs lines kept.

All three were validated against the starting repo (behavior passes; plan fails on all 25 items) and against a reference implementation I wrote in scratch (all pass), plus mutation tests. The agent can run them per item group, which matters for small models.

**Other components:** auto-continue (DECISIONS file moved to `.harness/`), stuck-detector, protected-paths (`test.mjs`, `BEHAVIOR.md`, `.git/**`), operator-controls, artifact-tracker, awareness, run-report, escalating context, and deny rules for `git checkout/reset/clean/stash/push` so the agent cannot wipe its own work. Tools are trimmed to read/write/edit/multi_edit/grep/bash. The system prompt gives the module grouping, the definition of done and batching advice suited to the call budget.
