Implement `parseCSV(text)` in `csv.mjs` (named export). It parses a CSV string and returns an array of rows; each row is an array of field strings.

Rules:

- Fields are separated by `,`. Records are separated by a line break: `\n` or `\r\n`. A lone `\r` (not followed by `\n`) is an ordinary character.
- A field is quoted only if its very first character is `"`. Inside a quoted field, commas, `\r` and `\n` are literal, and `""` stands for one `"`. The surrounding quotes are not part of the value.
- After a closing quote, the next character must be `,`, a line break, or the end of input. Anything else: throw an `Error` whose message contains `unexpected` (any case).
- A quoted field that is never closed: throw an `Error` whose message contains `unterminated` (any case).
- A `"` that is not the first character of a field is an ordinary character (`a"b` → `a"b`).
- Whitespace is never trimmed.
- Empty fields are empty strings: `a,,b` → `['a', '', 'b']`; `,` → `['', '']`.
- Empty input `''` returns `[]`.
- Every line produces a row, including empty lines (an empty line is `['']`), except that a single line break at the very end of the input only terminates the last record and does not start a new one: `'a\n'` → `[['a']]`, but `'a\n\n'` → `[['a'], ['']]`.
- Rows may have different lengths; do not pad them.
- Throw a `TypeError` if `text` is not a string.

Run `node test.mjs` to check your work.
