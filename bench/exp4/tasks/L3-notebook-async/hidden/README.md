# L3-notebook-async hidden material

- `full-suite.mjs`: the full suite of existing behavior (69 named cases, all described in
  `files/BEHAVIOR.md`). The grader runs it against a copy of the final workspace.
- `files/tests/run.mjs` is generated from it, not written by hand:

      node hidden/make-visible.mjs L3-notebook-async hidden/full-suite.mjs files/tests/run.mjs

  Rule: case names are sorted by `sha256("L3-notebook-async:" + name)` (hex string order) and the
  first `round(0.4 * 69) = 28` are kept, in their original order, with the suite's header and runner.
- `grade.mjs`: also holds 9 regression checks (behavior the migration is likely to break, all
  described in BEHAVIOR.md: lock released when open fails, all-or-nothing import, no-op tagNote
  writes nothing, renameTag's single event and timestamp, errors as rejections, check order,
  restore cleanup, backup without a journal, corrupt note files), the internal Promise checks for
  every function that took a trailing `cb`, the `index.mjs` API shape, the text rules and the limits.
- Mutants `import-not-atomic`, `open-leaks-lock` and `rename-per-note` do the whole migration but
  break existing behavior that the visible subset does not check.
