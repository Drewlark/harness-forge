# b2-inventory-report: rationale

**Shape:** autonomous-coding, trimmed to one writer in one session. The recommender suggested overnight-backlog, but eight small items under a 60-call budget fit one session better: fresh episodes would re-read the repo eight times. The system prompt asks for the "outer loop" behavior directly: do one item at a time, run `node test.mjs`, then tick it.

**Done = harness-verified** via `autonomy/goal` (with a completion audit) over:
- `tests` (`node test.mjs`)
- `plan-complete` (no `- [ ]` left in PLAN.md)
- `plan-intact` (PLAN.md differs from the first commit only by ticked boxes, so the agent cannot tick by deleting or rewording items)
- `tests-kept` (test.mjs has no fewer assertion lines than originally)
- `diff-integrity`

**test.mjs is not protected.** A PLAN item may legitimately change behavior that an existing test asserts. A ratchet on the assertion count plus anti-reward-hacking framing is enough here.

**Also included:** auto-continue, stuck-detector, `mask` context (no LLM summary calls), and deny rules for git commit/reset/stash/push. A commit would move the HEAD baseline that diff-integrity checks against.
