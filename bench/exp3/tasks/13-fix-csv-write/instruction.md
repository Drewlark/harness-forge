`toCSV(rows, options)` in `csv.mjs` has bugs; make it follow this spec.

`rows` is an array of plain objects. `options` is optional and may contain `columns` (an array of keys), `header` (default `true`) and `eol` (the line ending, default `'\r\n'`).

- **Columns.** The columns are `options.columns` in the given order if present, otherwise the keys of the first row in their insertion order. Keys of any row that are not columns are ignored, and a column a row does not have is an empty field.
- **Lines.** The output is a header line holding the column names, then one line per row, with fields separated by `,`. Every line ends with the `eol` string, including the last one: `toCSV([{ a: 1, b: 'x' }, { a: 2, b: 'y' }])` is `'a,b\r\n1,x\r\n2,y\r\n'`, and with `{ eol: '\n' }` it is `'a,b\n1,x\n2,y\n'`.
- **Header.** With `header: false` the header line is left out: `toCSV([{ a: 1 }], { header: false })` is `'1\r\n'`.
- **Values.** `null`, `undefined` and missing keys become an empty field. Every other value is converted with `String()`, so `0` is written as `0` and `false` as `false`.
- **Quoting.** A field that contains a comma, a double quote, `\n` or `\r` is wrapped in double quotes; this applies to header names too. Inside a quoted field every `"` is written as `""`, so `say "hi"` becomes `"say ""hi"""` and `a,b` becomes `"a,b"`. All other fields are written as they are, never quoted (spaces included).
- **No rows.** If `rows` is empty and no `columns` are given, the result is `''`. If `rows` is empty but `columns` are given, the result is just the header line (or `''` with `header: false`).

Run `node test.mjs` to check your work.
