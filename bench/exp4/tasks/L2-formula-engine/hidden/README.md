# L2-formula-engine hidden files

- `grade.mjs`: the grader. Met = all 20 PLAN.md item checks pass, all 20 items ticked, all
  regression checks pass (`REGRESSIONS` in grade.mjs: existing behaviour from BEHAVIOR.md that the
  planned work is likely to break), and the full suite passes.
- `full-suite.mjs`: the full test suite of existing behaviour (55 named cases). It holds for both the
  starting code and the solution.
- `make-visible.mjs`: builds `files/test.mjs` from the full suite by a seeded draw. Rule: rank case
  names by sha256 hex of `"L2-formula-engine:<case name>"` ascending and keep the first
  round(40%) = 22 cases, in suite order. Regenerate with
  `node hidden/make-visible.mjs L2-formula-engine hidden/full-suite.mjs files/test.mjs`.

Mutants: `stopped-at-15` (items 16-20 not done or ticked), `one-unticked` (item 9 done but not
ticked), `textjoin-skips-errors` (item 20 ignores errors in ranges: the Error values rule broken
late), `display-reevaluates` (item 18 makes `display` evaluate: breaks item 3 and the Reads rule),
`evaluate-returns-string` (item 1 foundation regressed: `evaluate` returns error codes as strings),
`tests-weakened` (printer drops needed parentheses and the visible test is edited to match), and
`printer-minus-parens`, `syntax-error-clears` and `input-rounds` (all items done, visible tests pass,
but existing behaviour from BEHAVIOR.md broken).
