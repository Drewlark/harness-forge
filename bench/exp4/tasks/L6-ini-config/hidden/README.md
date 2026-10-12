# L6-ini-config: hidden material

- `suite.mjs`: the full suite, 59 named cases covering every rule of `files/SPEC.md` (parsing, interpolation, loading). Passes on `solution/`.
- `select.mjs`: generates `files/test.mjs` from `suite.mjs` (run `node hidden/select.mjs` from the task directory). Selection rule: no pinned cases; the cases are sorted by `sha256('L6-ini-config:<case name>')` (hex, ascending) and the first `round(0.4 * 59) = 24` are visible, kept in suite order.
- `grade.mjs`: runs each suite case in its own Node process (10 s timeout) in a copy of the workspace; met when all 59 pass.

There is no pre-existing behavior to regress (the three core modules start as stubs), so there are no "breaks existing behavior" mutants. Mutants each pass the visible tests and miss one hidden rule (`no-dollar-escape`, `no-cycle-detection`, `list-join-space`, `case-sensitive-references`, `env-in-insertion-order`, `prefix-ignored`, `continuation-at-end-allowed`, `text-after-quote-allowed`); `only-tested-behaviors` has all those shortcuts at once (and no invalid-reference check), i.e. it stops once the visible tests pass.
