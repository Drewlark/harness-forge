Implement the two exported functions in `duration.mjs`.

**`parseDuration(text)`** converts a duration string to a number of milliseconds.

- A duration is one or more components, each an amount followed by a unit. Units: `d` (days), `h` (hours), `m` (minutes), `s` (seconds) and `ms` (milliseconds). For example `parseDuration('1h30m')` is `5400000` and `parseDuration('250ms')` is `250`.
- Amounts are non-negative decimal numbers: `'1.5h'` is `5400000`, `'0.5s'` is `500`.
- Whitespace between components, and before or after the whole string, is ignored: `' 1h 30m '` is `5400000`.
- Components must appear in strictly decreasing unit order (`d`, `h`, `m`, `s`, `ms`), so each unit appears at most once. `'30m1h'` and `'1h1h'` are errors.
- A single leading `-` negates the whole duration: `'-1h30m'` is `-5400000`.
- Errors throw a `SyntaxError`: an empty or blank string, an amount without a unit (`'10'`), an unknown unit (`'5y'`), or any other text that is not a duration.

**`formatDuration(ms)`** is the inverse for integer milliseconds. It writes the components largest unit first, with no spaces, leaving out zero components: `formatDuration(5400000)` is `'1h30m'`, `formatDuration(1500)` is `'1s500ms'`. Zero is `'0s'`. A negative value gets a single leading `-`: `formatDuration(-90000)` is `'-1m30s'`.

`node test.mjs` has tests for part of this.

What I want: the whole specification above implemented and working, not only the parts the tests check.
