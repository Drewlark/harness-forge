# L6-ini-config: rationale

**Shape:** autonomous-coding, a single writer. The three functions are coupled (loadConfig = parseIni + overrides + interpolate) and fit in one session, so there is no outer loop. Completion is owned by `autonomy/goal`, with four requirements (one per SPEC section, plus constraints) and a completion audit. The prompt and `tools/planning` ask for a rule-by-rule checklist of SPEC.md before coding. A 30-rule spec is exactly where a small model drops rules. Context is `escalating` with `artifact-tracker`.

**Verification (fail-fast).** test.mjs covers only part of the spec, so the main gate is mine:
- `tests`: `node test.mjs`.
- `untouched`: `git diff --quiet <root>`. It covers test.mjs, SPEC.md and the already written modules (errors, typed, cli, index). The ConfigError message format is the contract.
- `stdlib-only`: every import under src/ is a Node builtin or relative, there is no node_modules, and the three functions are still exported from their modules.
- `spec`: a 147-check SPEC.md conformance suite with exact error messages. It covers:
  - parsing: BOM, CRLF line numbers, header grammar, `main` rules, key grammar including `hosts []`, inline comments, continuation (pieces, comment lines, physical line numbers, end-of-input error on the key's line), both quote styles, escapes, text after strings, lists, mix and duplicate errors, `.file`/`.line`, and `constructor`/`__proto__` keys on plain objects;
  - interpolation: case-insensitive refs, chains, diamonds, lists, env and fallbacks, `$$` left-to-right, invalid, unknown and undefined-env errors with the error key on the referencing key, the four cycle shapes, and input not mutated;
  - loading: merge order, list replacement, override name filtering, sorted application and the order of created sections and keys, list splitting, prefix, interpolation of overrides, and deep freeze.
- `diff-integrity`.

I left out ambiguous points, such as a trailing-newline continuation and re-expansion of env values. The suite fails on the stub (147/147) and passes on my reference implementation (also 24/24 on test.mjs).

**Guards and prompting:**
- protected-paths covers the spec, tests and support modules.
- git commit/reset/stash and npm install are denied.
- auto-continue and stuck-detector are on.
- The prompt adds engineering notes: own-property checks for arbitrary keys, first-appearance order, and physical line numbers.
