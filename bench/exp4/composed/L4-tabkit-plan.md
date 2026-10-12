# L4-tabkit-plan: rationale

**Shape:** a single-writer `autonomous-coding` session with a stop gate, for the same reasons as L1. Fifteen additions share index.mjs, README and CHANGELOG, and the budget is 150 calls. A per-item outer loop would spend it re-orienting, and its own PLAN.md edits (`[~]`, notes, "Fix:" items) could break the "only ticks change" expectation. Ticks in PLAN.md are the on-disk progress record across `escalating` context resets.

**Verification.** The tests check almost none of the standing rules, so a `guardrails/claude-hooks` SessionStart hook installs three scripts in `.git/hf-checks/`. That directory is outside the working tree, so it does not break rule 3 ("no files outside src/"). A `stop-gate` (maxBlocks 6) runs them with `node tests/run.mjs` and diff-integrity:
- `behavior.mjs`: 19 groups of BEHAVIOR.md characterization checks (CSV, tables, types, sort, aggregates, formatting, dates, describe, CLI, immutability).
- `plan.mjs [items]`: per-item acceptance checks built from PLAN.md's examples and exact error messages, plus "never changes its input". Ambiguous corners are deliberately left out.
- `rules.mjs`: the standing rules, each checked mechanically:
  - rule 1: JSDoc @param/@returns for every `export function`, and no arrow-function exports;
  - rules 2 and 3: tests/, fixtures/ and package.json unchanged, no new files outside src/, nothing deleted (compared against the first commit; dot directories and journals ignored);
  - rule 4: the README API table matches the index exports, in sort order, with the declaring file;
  - rule 5: exactly one `- Item <n>:` line under Unreleased per ticked item, with the rest of CHANGELOG unchanged;
  - PLAN.md: only the ticks changed.

All three were validated against the starting repo and a reference solution in scratch, and mutation-tested.

**Other components:** auto-continue with its DECISIONS file moved into `.harness/` (a root DECISIONS.md would break rule 3), stuck-detector, protected-paths (`tests/**`, `fixtures/**`, `package.json`, `BEHAVIOR.md`, `.git/**`), operator-controls, artifact-tracker, awareness, run-report, escalating context, and deny rules for destructive git commands. There are no git checkpoints, so the harness creates no commits or files of its own. Tools are trimmed to six. The prompt lists the standing rules, a suggested grouping and the definition of done.
