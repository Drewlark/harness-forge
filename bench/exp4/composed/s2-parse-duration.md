# s2-parse-duration: rationale

**Shape:** autonomous-coding with `autonomy/goal` (completion audit on). The brief says the tests cover only part of the spec and asks for "the whole specification, not only the parts the tests check". So the key component is a harness-owned `spec` verifier derived only from the brief:
- every example
- decimals and whitespace (around and between components)
- `m` vs `ms`
- strict unit order and no repeats
- a single leading `-`
- SyntaxError on 21 malformed inputs (empty, blank, `10`, `5y`, `30m1h`, `1h1h`, `--1h`, trailing junk, ...)
- formatDuration cases (`0s`, omitted zero components, negatives)
- a parse/format round trip

Ambiguous edge cases (`.5s`, `1 h`, uppercase units, non-integer ms) are deliberately left out so the gate cannot trap a reasonable implementation. It was checked to pass on a reference implementation.

**Also gated on:** `node test.mjs`, test.mjs untouched (also protected), and diff-integrity. Also included: auto-continue, stuck-detector, `mask` context, and git commit/reset/stash denied.
