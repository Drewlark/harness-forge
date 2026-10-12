# b1-todo-core: rationale

**Shape:** a single-writer session (trimmed autonomous-coding). I did not use the outer loop that `recommend` suggests (overnight-backlog). The eight items are small and touch the same three files, and with a 60-call budget, eight fresh episodes would spend most of it re-reading the same files. One session with `mask` context fits easily.

**Done is owned by the harness:** `autonomy/goal` accepts `complete` only when all four checks pass:
- `node test.mjs` passes.
- `plan-ticked`: PLAN.md has no `- [ ]` left and at least 8 `- [x]`.
- `tests-not-weakened`: test.mjs has at least as many test/assert lines as at the root commit. Tests can be updated when an item changes behaviour, but not deleted.
- `diff-integrity`.

The goal's audit before accepting checks each item against PLAN.md.

**Process:** the prompt sets the loop "implement item, run `node test.mjs`, tick that item only", which covers "keep passing throughout".

**Left out on purpose:**
- test.mjs is not protected, because a plan item may legitimately change asserted behaviour.
- No auto-continue (the goal already refuses early stops), no subagents, no judge, no git checkpoints (they would move HEAD).

**Other settings:** git commit/reset/stash/rebase/push are denied. Background-shell tools are removed so the small model has fewer tools to choose from.
