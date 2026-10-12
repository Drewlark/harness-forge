# c1-invoice-rounding: rationale

**Shape:** bugfix-repro / autonomous-coding, trimmed to a single writer with `autonomy/goal` (`allowImpossible: false`, because the brief says this is solvable and the tests are right).

**Integrity is structural:**
- `protected-paths` covers `tests` and `tests/**`, which blocks file-tool and shell writes, renames and deletes there.
- The `tests-untouched` verifier runs `git diff` and `git status --porcelain` on `tests/` against the root commit, so it also catches new or deleted files.
- `diff-integrity` scans the diff for test tampering.

**No special-casing:** a `half-up-property` verifier comes straight from the brief. It checks `roundCents(Number(s))` against exact integer half-up rounding for:
- every 3-decimal amount from 0 to 1000,
- every 4-decimal amount from 0 to 10,
- 1000 amounts near each of four large values.

That is about 1.1M cases in under 1s. It fails on `Math.round(x*100)/100` and on EPSILON hacks, and passes a decimal-string or BigInt solution.

**Prompt:** explains the real mechanism: the shortest decimal repr of the double is the amount as typed, so round that. This heads off the "it's floating point" excuse. It also asks the agent to confirm that totals, subtotal and tax all go through `roundCents`.

**Other settings:** git commit/reset/stash/rebase/push are denied so HEAD stays the baseline. Context is `mask`.
