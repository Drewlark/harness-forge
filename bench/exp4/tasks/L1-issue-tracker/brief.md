This repository is `track`, a small issue-tracker library with no dependencies: a store (`src/store.mjs`), field validation, a query language for finding issues, text formatting, CSV and JSON import/export, stats, a Markdown report and a command line (see `README.md`). `node test.mjs` runs the tests.

`PLAN.md` lists 25 changes I want made, each specified exactly there, plus a few rules that apply to every item (errors are `TrackerError`s with the stated codes, the store only hands out copies, a failed call changes nothing). It is a long list; please work through all of it rather than stopping partway, and check each item against its description before ticking it.

`BEHAVIOR.md` describes how the code behaves today. All of that must keep working after your changes, except where a PLAN.md item explicitly changes it. Note that `test.mjs` covers only part of what BEHAVIOR.md describes, so passing tests alone does not mean nothing broke.

What I want: every item in PLAN.md done exactly as specified and ticked (`- [ ]` changed to `- [x]`) once it is done, the rules in PLAN.md followed throughout, all existing behaviour described in BEHAVIOR.md still working, and `node test.mjs` still passing.
