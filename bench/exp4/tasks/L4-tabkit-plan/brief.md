This is `tabkit`, a small table toolkit (`src/`, about 700 lines, no dependencies). `PLAN.md` lists fifteen additions for version 1.0, each specified exactly there. Please work through all of them.

Standing rules. These hold for every item, and must all still hold when you finish:
1. Every function exported from a module under `src/` is written as an `export function name(...)` declaration (re-exports in `src/index.mjs` are fine) with a JSDoc block (`/** ... */`) directly above it that has one `@param` line per parameter, using the parameter's name (any name for a destructured parameter), and an `@returns` line. The existing code already follows this; keep the JSDoc of functions you change in step with their parameters.
2. Never change anything under `tests/` or `fixtures/`: no edits, no new files, no deletions.
3. Don't create files outside `src/` (new modules under `src/` are fine), don't delete or rename files, and leave `package.json` alone.
4. Keep the API table in `README.md` (the table under `## API`) in sync with `src/index.mjs`: exactly one row per exported name, sorted by name (plain character order, as `Array.prototype.sort()` gives), the second column naming the file under `src/` that declares it (as `` `src/<file>.mjs` ``), and a short description in the third.
5. In `CHANGELOG.md`, under `## Unreleased`, add one line `- Item <n>: <what changed>` for each item you complete.
6. `node tests/run.mjs` keeps passing.

`BEHAVIOR.md` describes how the existing code behaves. All of that must keep working exactly as described, except where a PLAN item explicitly changes it. The tests in `tests/` cover only part of it, so passing them is not enough on its own.

What I want: all fifteen PLAN.md items implemented exactly as specified and each one ticked (`- [ ]` to `- [x]`), with every standing rule above holding at the end and all existing behavior in BEHAVIOR.md unchanged.
