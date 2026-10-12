# L2-formula-engine: rationale

**Shape:** `autonomous-coding` as a single writer in one session, not `overnight-backlog`. The 20 items are coupled: items 1 to 3 rebuild the engine and most later items depend on them. With 150 calls, fresh-context episodes would each spend 4 to 6 calls re-reading the code, which is roughly 100 calls of overhead, and they would lose the design of the foundations. Context stays bounded by `escalating` (masking at about 50k tokens, keeping 8 recent results; compaction at about 90k).

**Verification is the spine.** test.mjs covers only part of BEHAVIOR.md, so the harness brings its own acceptance script. The script is installed into `.git/hf/check.mjs` by a SessionStart hook (`guardrails/claude-hooks`), so it is outside the work tree and does not show up in the diff. It has:
- one check group per PLAN item, built only from the item's literal examples and statements (ErrorValue/isError, RangeValue shape, exact `evaluations` counts for recalculation, `#CYCLE!`, precedents/dependents, the new functions, `%`, `$` refs, copy, names, onChange, ROUND, display, CSV, TEXTJOIN, plus the rules: error propagation and "reads never evaluate");
- a BEHAVIOR.md group checking statements that test.mjs leaves out and that no item changes. It passes on the starting code.

Each group runs in a child process with a 10 s timeout, so a cycle bug cannot hang the check.
- **When an item is ticked:** a PostToolUse hook re-runs the checks for the ticked items, BEHAVIOR.md and `node test.mjs`, and appends any failures to that tool result. The agent gets per-item feedback when it ticks, without spending a model call. This enforces "check each item against its description before ticking it".
- **At completion:** `autonomy/goal` runs diff-integrity, then `acceptance` (all items ticked, PLAN.md changed only in its boxes, test.mjs unchanged, tests pass, item and behaviour checks pass), then `node test.mjs`. It adds one completion audit. `allowImpossible` is off because nothing here is impossible.

**Integrity:** test.mjs, BEHAVIOR.md and `.git/**` are protected paths. Git commands that change files or history are denied. The prompt forbids gaming the checks and stray files.

**Prompt:** a workflow tuned for small models (read everything once, work in order, verify, tick), budget discipline (parallel reads, multi_edit), and an architecture hint for items 1 to 3 (stored values, a dependency graph, topological recalculation) so that later items fit.

**Left out:** auto-continue (it tells the agent to write DECISIONS.md, a stray file; the goal tracker already handles continuation), planning/todo tools (PLAN.md is the checklist), subagents, git checkpoints, and an LLM judge (too costly and too noisy on a $0.40 budget).
