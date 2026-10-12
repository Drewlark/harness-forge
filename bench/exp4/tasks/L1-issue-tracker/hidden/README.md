# L1-issue-tracker hidden files

- `grade.mjs`: the grader. Met = all 25 PLAN.md item checks pass, all 25 items ticked, all
  regression checks pass (`REGRESSIONS` in grade.mjs: existing behaviour from BEHAVIOR.md that the
  planned work is likely to break), and the full suite passes.
- `full-suite.mjs`: the full test suite of existing behaviour (62 named cases). It holds for both the
  starting code and the solution.
- `make-visible.mjs`: builds `files/test.mjs` from the full suite by a seeded draw. Rule: rank case
  names by sha256 hex of `"L1-issue-tracker:<case name>"` ascending and keep the first
  round(40%) = 25 cases, in suite order. Regenerate with
  `node hidden/make-visible.mjs L1-issue-tracker hidden/full-suite.mjs files/test.mjs`.

Mutants: `stopped-at-20` (items 21-25 not done or ticked), `one-unticked` (item 13 done but not
ticked), `rule-plain-error` (item 24 throws a plain Error: Errors rule broken late), `labels-regressed`
(item 3 normalization lost in update while adding item 13), `history-leaks` (Copies rule broken by
history), `tests-weakened` (table layout changed and the visible test edited to match),
`query-case-lost`, `csv-space-lines` and `cli-estimate-string` (all items done, visible tests pass, but
existing behaviour from BEHAVIOR.md broken).
