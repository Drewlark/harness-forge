This repository is `cells`, a small spreadsheet formula engine with no dependencies: a tokenizer, parser and printer for formulas, an evaluator with built-in functions, and a `Sheet` class (see `README.md`). `node test.mjs` runs the tests.

`PLAN.md` lists 20 changes I want made, each specified exactly there, plus rules that apply to every item. The first three items change how the engine works inside (errors become values, ranges become values, formulas are recalculated when something changes instead of when read), and many later items build on them, so do them in order. It is a long list; please work through all of it rather than stopping partway, and check each item against its description before ticking it.

`BEHAVIOR.md` describes how the code behaves today. All of that must keep working after your changes, except where a PLAN.md item explicitly changes it. Note that `test.mjs` covers only part of what BEHAVIOR.md describes, so passing tests alone does not mean nothing broke.

What I want: every item in PLAN.md done exactly as specified and ticked (`- [ ]` changed to `- [x]`) once it is done, the rules in PLAN.md followed throughout, all existing behaviour described in BEHAVIOR.md still working, and `node test.mjs` still passing.
