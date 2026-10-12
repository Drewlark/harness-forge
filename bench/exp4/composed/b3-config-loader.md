# b3-config-loader: rationale

**Shape:** a single-writer session with the autonomous-coding core: `autonomy/goal` with harness verification, stuck detection, resilience and a git/dangerous-command guard. I did not use the recommended overnight-backlog outer loop. Its per-task verifier here could only be "tests still pass", which is already true before any work, so the loop would tick items whether or not they were done. The brief also wants the agent itself to tick items. Eight small coupled edits to three files fit easily in one context, and with a 60-call budget, fresh-context episodes would spend most calls re-reading the code.

**Done is proven by:** `node test.mjs`. `plan-ticked` checks that no `- [ ]` is left and that the number of ticked items is not lower than the number of items in the starting commit, so items can't be deleted or reworded away. `tests-preserved` uses a numstat check against the root commit: test.mjs may gain lines but no existing line may change. That allows a new test if an item asks for one. `diff-integrity` is also on. The goal's completion audit makes the agent check each PLAN item against its diff before the run ends. Impossible is disabled because the plan is meant to be doable.

**Prompt:** a per-item ritual (implement, then run tests, then tick) that matches "keep tests passing throughout" and "tick when done".

**Left out:** git-checkpoints (commits would hide the diff from the integrity checks), auto-continue (the goal already refuses early stops, and auto-continue would ask the agent to write DECISIONS.md into the repo), judges, subagents and planning tools (PLAN.md is the plan). The context strategy is `mask`, which costs no extra model calls.
