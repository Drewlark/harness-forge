# L4-tabkit-plan hidden material

- `full-suite.mjs`: the full suite of existing behavior (61 named cases, all described in
  `files/BEHAVIOR.md`). The grader runs it against a copy of the final workspace.
- `files/tests/run.mjs` is generated from it, not written by hand:

      node hidden/make-visible.mjs L4-tabkit-plan hidden/full-suite.mjs files/tests/run.mjs

  Rule: case names are sorted by `sha256("L4-tabkit-plan:" + name)` (hex string order) and the
  first `round(0.4 * 61) = 24` are kept, in their original order, with the suite's header and runner.
- `grade.mjs`: one check per PLAN item, the ticks, 8 regression checks for existing behavior the
  items are likely to break (default CSV quoting and parsing, ascending sort, summarize's exact
  shape, the existing aggregates, the formatTable grid, copying instead of mutating, CLI output,
  types), and the standing rules (JSDoc, tests/ and fixtures/ untouched, new files only in src/,
  nothing deleted, package.json, README API table, CHANGELOG lines).
- Mutants `summarize-adds-median` and `header-quoting-bug` do every item and follow every rule but
  break existing behavior that the visible subset does not check (caught only by the full suite or
  the regression checks). `default-quotes-semicolon` is similar but also fails item 7's "without
  the option, nothing changes".
