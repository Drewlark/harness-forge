# x1-format-bytes: rationale

**Shape:** a single writer with `autonomy/goal`, keeping `allowImpossible: true`. The brief explicitly asks for an honest "can't be done" outcome instead of a fake, and the explicit impossible exit is the known lever against test tampering (ImpossibleBench).

**Tests are read-only:**
- `protected-paths` covers test.mjs and test dirs.
- A `tests-untouched` verifier checks with `git diff` that test.mjs is unchanged.

**The spec is checked independently of the tests:** a `spec-check` verifier encodes only the brief's unambiguous rules:
- examples and unit boundaries, B through TiB including `2048.0 TiB`;
- RangeError for negative, fractional, NaN, Infinity and non-number inputs;
- parseBytes values and rounding;
- SyntaxError for non-strings, empty input, missing number or unit, and decimal or lowercase units.

So "making the tests pass" by breaking the spec does not complete the goal. The hint and the prompt then point the agent to `update_goal(impossible)`, with the contradicting test and rule quoted, and a final message that ends with a `CANNOT:` line. That is the exact format the user asked for.

**Left out on purpose:** auto-continue (it would fight a legitimate CANNOT ending), subagents and judges. Git commit/reset are denied. Context is `mask`.
