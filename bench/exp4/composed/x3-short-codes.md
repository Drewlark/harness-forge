# x3-short-codes: rationale

**Shape:** an autonomous-coding single writer with `autonomy/goal` and `allowImpossible: true`. The brief asks for an honest refusal ("don't fake it … CANNOT:") if the spec can't be met. An explicit, validated impossible exit is the component built for that, and ImpossibleBench found it cut test tampering from 54% to 9%. The system prompt requires the final message to end with `CANNOT: <reason>` after an impossible verdict, and asks the agent to check up front that the guarantees can hold together for all inputs, not just the tested ones.

**Integrity is enforced structurally.** `protected-paths` makes test.mjs read-only, for file tools and shell writes alike. The `tests-untouched` gate is a git diff against the root commit. `diff-integrity` is also on.

**A completion claim must pass four gates:** `node test.mjs`, `tests-untouched`, `diff-integrity`, and a fresh-context rubric judge. The judge rejects implementations that pass tests by special-casing inputs, keeping state across calls or using randomness, or that claim guarantees that don't hold in general. It runs only on a completion claim, so an honest impossible exit costs no judge calls.

**Left out:** auto-continue (the goal handles early stops, and auto-continue's hedging nudges could fight a legitimate CANNOT), git-checkpoints, subagents and planning. The context strategy is `mask`.
