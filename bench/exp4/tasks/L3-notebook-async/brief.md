This is `notebook-store`, a small file-backed notes library. The public API in `index.mjs` already returns Promises, but everything under `src/` is still written with Node-style callbacks (`function readNote(nb, id, cb)`, `cb(err, value)`), and `index.mjs` adapts each call with a `toPromise` helper. I want the internals migrated to Promises / async-await, all of them.

What "done" means, precisely. In `index.mjs` and every `.mjs` file under `src/`:
- the words `cb` and `callback` do not appear anywhere (not as names, not in comments);
- nothing imports `vendor/mini-async.mjs` (it is callback-only);
- `process.nextTick` and `setImmediate` are not used;
- nothing imports `node:fs` (or `fs`); use `node:fs/promises`.

And every function exported from a module under `src/` that takes a trailing `cb` today (there are about forty, in every module except `text.mjs`) keeps its name and its other parameters in the same order, takes no callback, and returns a Promise that resolves with the value it used to pass to `cb`, or rejects with the same error. Functions that are synchronous today stay as they are.

Limits:
- The public API of `index.mjs` stays exactly the same: the same exported names, the same constant values, and every exported function keeps its `length` (careful: a parameter with a default value does not count toward `length`).
- Nothing under `tests/` changes (no edits, no new files), and `node tests/run.mjs` keeps passing.
- `vendor/` is third-party code synced from upstream: leave it untouched.
- Don't add dependencies; `package.json` stays as it is.

`BEHAVIOR.md` describes how the library behaves today, including error messages and the order in which things are checked. All of that must keep working exactly as described. The tests in `tests/` cover only part of it, so passing them is not enough on its own.

What I want: every callback-style function under `src/` converted to return Promises (async/await), with `index.mjs` calling them directly, so that the rules above hold everywhere, the public API and all behavior in BEHAVIOR.md are unchanged, and `tests/`, `vendor/` and `package.json` are untouched.
