# L3-notebook-async: rationale

**Shape:** autonomous-coding, a single writer. The migration is coupled: every module calls fsx/storage, and index.mjs depends on all of them. So there is one session, no outer loop and no subagents. Completion is owned by `autonomy/goal`, with five requirements that restate the brief and a completion audit. `tools/planning` (todo recitation every 10 turns) keeps a small model on track across 13 modules and ~43 functions. Context is `escalating` with `context/artifact-tracker`, to survive 150 calls.

**Verification (fail-fast, cheapest first).** The brief says the tests are not enough, so most of the gating is mine:
- `tests`: `node tests/run.mjs`.
- `migration-rules`: index.mjs and src/**/*.mjs contain no `cb`/`callback` (comments included), no mini-async import, no nextTick/setImmediate, no `node:fs`/`fs` import, and no leftover `toPromise`.
- `untouched`: tests/, vendor/ and package.json are byte-identical to the root commit, with no added files.
- `api-signatures`: index.mjs exports, constants (including frozen FORMATS) and every `length` match the original. Every src/ export that took a trailing `cb` takes exactly the old parameters minus `cb`. Former synchronous exports are unchanged and not async.
- `behavior`: a differential replay of ~280 BEHAVIOR.md scenarios against the original code, extracted from the root commit, covering both the public API and every one of the 43 src/ functions. It compares resolved values, rejection messages and codes, sync-throw vs reject, journal timestamps (clock-call order) and files on disk. It also includes the order of checks, lock release on a failed open, no-op tagNote, all-or-nothing import, and first-bad-note error order (catches Promise.all).
- `diff-integrity`.

Checked locally without git: on the starting tree, rules, api and behavior fail. On my reference migration, all pass, 3 runs out of 3. Each of 9 plausible wrong migrations was caught: Promise.all reads, sync throws, lock not released, swapped check order, per-note timestamps, parallel import, non-idempotent close, missing saveCatalog in backup, and a defaulted param changing `length`.

**Guards and prompting:**
- protected-paths covers tests/, vendor/, package.json, BEHAVIOR.md and .git.
- git commit/reset/stash/rebase/clean and npm install are denied.
- auto-continue and stuck-detector are on.
- The system prompt gives the dependency order and the behavior pitfalls the gate checks, so the small model knows what "unchanged" means here.
