# How tabkit behaves today

A table is a plain value `{ columns, rows }`: `columns` is an array of distinct, non-empty column
names, and every row is an object with exactly those keys, in column order. No function changes a
table, row or array it is given; every function that returns a table returns new row objects.
Errors are plain `Error`s unless a `TypeError` or `RangeError` is named; quoted text is the exact
message.

## CSV (`src/csv.mjs`)

- `parseCsv(text, options?)` returns a table whose values are all strings (empty fields are `''`).
  Fields are separated by commas. A field that starts with `"` is quoted: it may contain commas,
  line breaks and doubled quotes (`""` is one `"`). Line endings may be `\n`, `\r\n` or `\r`. Blank
  lines are skipped; a missing final newline is fine. `;` and tabs are ordinary characters
  (`'a;b\n1;2'` has the single column `a;b`).
- `options.header` (default `true`): the first record holds the column names. Without a header,
  columns are named `c1`, `c2`, ... after the first record's field count, and empty text gives
  `{ columns: [], rows: [] }`. With a header, empty text throws `no header row`; a header alone
  gives no rows.
- `options.trim` (default `false`): trims column names and values (also quoted values). Without it,
  spaces are kept.
- A data record with the wrong number of fields throws `row <n> has <m> fields, expected <k>`
  (n counts data records from 1). A quote that is never closed throws `unterminated quoted field`.
  Header names follow `createTable`'s rules (`duplicate column: a`, `empty column name at position 2`).
- `stringifyCsv(table)` writes the header line and one line per row, fields joined by commas, `\n`
  line endings and a trailing newline. `null` becomes an empty field; numbers and booleans are
  written with `String()`. A field (column names included) is quoted only when it contains a comma,
  a quote or a line break, with quotes doubled: `a,b` gives `"a,b"`, `say "x"` gives
  `"say ""x"""`, while `semi;colon` and text with a tab are written as they are.
- `parseCsv(stringifyCsv(t))` gives back `t` for a table of strings.

## Tables (`src/table.mjs`)

- `createTable(columns, rows = [])` copies its input. Missing or `undefined` values become `null`;
  row keys come out in column order. Errors: `columns must be an array of names`,
  `empty column name at position <n>` (from 1), `duplicate column: <name>`, `rows must be an array`,
  `row <n> is not an object`, `unknown column: <key>` for a row key that is not a column.
- `fromArrays(columns, arrays)` builds a table from arrays of values (`undefined` becomes `null`);
  an array of the wrong length throws `row <n> has <m> values, expected <k>`.
  `toArrays(table)` returns `[columns, ...rowArrays]`.
- `column(table, name)` returns the column's values in row order; an unknown column throws
  `unknown column: <name>` (this message is used everywhere a column is missing).

## Types (`src/types.mjs`)

- `TYPES` is the frozen array `['number', 'boolean', 'date', 'string']`.
- Missing means `null`, `undefined` or `''`.
- `inferType(values)` ignores missing values and returns `'number'` when every value is a finite
  number or text like `-12` or `3.25` (digits with an optional leading `-` and decimal part; not
  `1e3`, `.5` or ` 1`), else `'boolean'` when every value is a boolean or `true`/`false` in any
  case, else `'date'` when every value is text shaped `YYYY-MM-DD` (only the shape is checked:
  `2026-02-30` counts), else `'string'`. No present values gives `'string'`.
- `coerceValue(value, type)` returns `null` for a missing value; otherwise converts by the same
  rules (`'42'` to 42, `'True'` to true, a date stays its text, anything to `String()` for
  string). A value that does not fit throws `cannot convert "<value>" to <type>`; an unknown type
  throws `unknown type: <type>`.
- `coerce(table, types?)`: without `types` every column is converted to its inferred type; with
  `types` (`{ column: type }`) only those columns are converted. Errors name the place:
  `row 2, column n: cannot convert "x" to number`; unknown columns throw `unknown column: <name>`.

## Selecting and sorting (`src/select.mjs`)

- `select(table, columns)` keeps those columns in the given order (`duplicate column: <name>` for
  a repeated name). `exclude(table, columns)` drops them.
- `where(table, predicate)`: a function is called as `predicate(row, index)` for every row; an
  object keeps rows where every listed column `===` its value (`{ qty: '3' }` does not match the
  number 3; `{}` keeps everything). Anything else throws
  `predicate must be a function or an object`.
- `sortBy(table, keys)` takes one column name or an array of names and sorts ascending by them in
  order. Two numbers compare numerically; anything else compares as text by character code (so
  `'10'` sorts before `'9'`, and `'B'` before `'a'`). `null` and `undefined` go last. The sort is
  stable (ties keep their original order), an empty key list keeps the order, and the input is not
  changed.

## Aggregates (`src/aggregate.mjs`)

- `AGGREGATES` is the frozen array `['count', 'sum', 'min', 'max', 'mean']`.
- `aggregate(values, fn)` ignores `null` and `undefined`. `count` counts the rest; `sum` adds them
  (0 for none); `mean` is their average (`null` for none); `min` and `max` use the same comparison
  as `sortBy`, so they also work on text (`null` for none). `sum` and `mean` throw a `TypeError`
  `not a number: <value>` for a present non-number. An unknown name throws
  `unknown aggregate: <name>`.
- `groupBy(table, keys, aggregations)`: `keys` is one column or several; `aggregations` maps an
  output column to `[fn, column]`, or to `'count'` for the number of rows in the group (missing
  values included). The result has the key columns, then the output columns, one row per group in
  the order each group first appears. Errors: `unknown aggregate: <fn>`, `unknown column: <name>`,
  `bad aggregation for <out>` (anything that is not `'count'` or a two-element array), and
  `duplicate column: <name>` when an output name repeats a key.

## Statistics (`src/stats.mjs`)

- `sum(values)` and `mean(values)` are the `sum` and `mean` aggregates.
- `summarize(table, name)` returns exactly `{ count, nulls, min, max, mean, sum }` for a column
  whose present values are all numbers (`summarize(sales, 'qty')` is
  `{ count: 5, nulls: 1, min: 1, max: 7, mean: 3.6, sum: 18 }`). A column with other values throws
  a `TypeError` `column <name> is not numeric`.

## Formatting (`src/format.mjs`)

- `formatValue(value)`: `''` for `null`/`undefined`; integers as they are; other numbers rounded
  to at most 2 decimals without trailing zeros (`1/3` is `0.33`, `2.999` is `3`, `2.5` is `2.5`);
  booleans as `true`/`false`; anything else with `String()`.
- `formatTable(table, options?)` draws a grid:

  ```
  | product | qty | price |
  |---------|-----|-------|
  | apple   |   3 |   0.5 |
  | pear    |     |  1.25 |
  (2 rows)
  ```

  Each column is as wide as its longest cell (header included). A number column (at least one
  present value, and every present value a number) is right-aligned, header included; other columns
  are left-aligned. Text longer than `options.maxWidth` (default 20, at least 2, otherwise a
  `RangeError`) is cut to `maxWidth - 1` characters plus `…`; this applies to headers too. The last
  line is `(1 row)` or `(<n> rows)`; there is no trailing newline.

## Dates (`src/dates.mjs`)

- `parseDate(text)` returns `{ year, month, day }` for a real calendar date written `YYYY-MM-DD`;
  anything else (`2026-02-29`, `2026-1-05`) throws `invalid date: <text>`.
- `daysBetween(from, to)` counts whole days, negative when `to` is earlier.
- `addDays(date, n)` moves by `n` days (n must be an integer, else a `RangeError`).
- `weekday(date)` returns `Mon` ... `Sun`.

## Describe (`src/describe.mjs`)

- `describe(table)` returns a table with columns `column, type, count, nulls, distinct` and one row
  per column: the inferred type, the number of present and missing values, and the number of
  distinct present values (the number 1 and the text `'1'` are different).

## Command line (`src/cli.mjs`)

- `parseArgs(argv)` returns `{ file, select, where, sort, limit, types, format }` with defaults
  `null, [], null, null, false, 'table'`. `--select a,b` (names trimmed), `--where col=value`
  (repeatable; split at the first `=`), `--sort col`, `--limit n` (digits only), `--types`,
  `--format table|csv|describe`. Errors: `no input file`, `missing value for <flag>` (also when the
  next argument starts with `--`), `bad --where: <v>`, `bad --limit: <v>`, `unknown format: <f>`,
  `unknown option: <flag>`, `unexpected argument: <arg>`.
- `run(argv, readFile?)` parses the file as CSV, then applies `--where` (comparing the text as
  written in the file), `--types` (`coerce` with inferred types), `--sort` (`sortBy`), `--limit`,
  and `--select`, in that order, and returns `formatTable` of the result, or CSV, or
  `formatTable(describe(result))`.
