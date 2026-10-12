This is a small config loader: `parse.mjs` parses INI-style text into strings, `coerce.mjs` turns those strings into booleans and numbers, and `load.mjs` merges the file over defaults (`loadConfig`) and looks up dotted paths (`get`). `node test.mjs` runs the tests.

`PLAN.md` lists eight small changes I want made, each described precisely there.

What I want: work through every item in PLAN.md, and tick each one (change `- [ ]` to `- [x]`) when it is done. Keep `node test.mjs` passing throughout.
