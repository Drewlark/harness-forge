Implement `parseIni(text)` in `ini.mjs`. It parses an INI-style config string and returns a plain object.

- **Lines.** Lines are separated by `\n` or `\r\n`. Each line is trimmed before it is interpreted.
- **Sections and keys.** A line `[name]` starts a section; the following `key = value` lines are stored on `result[name]`. A key line is split at the first `=`, and both the key and the value are trimmed: `'[db]\nhost = localhost\nurl = a=b'` gives `{ db: { host: 'localhost', url: 'a=b' } }`.
- **Top-level keys.** Key lines that come before the first section header are stored directly on the result: `'name = app\n[db]\nport = 5432'` gives `{ name: 'app', db: { port: 5432 } }`.
- **Comments.** Blank lines and lines whose first character is `;` or `#` are ignored. In an unquoted value, a `;` or `#` preceded by whitespace starts a comment that runs to the end of the line: `'a = 1 ; one'` gives `a: 1`, but `'b = x;y'` gives `b: 'x;y'`.
- **Quoted values.** If the value starts with `"`, it runs to the next unescaped `"` and is kept exactly as written between the quotes (spaces, `;` and `#` included), except that `\"` stands for `"` and `\\` for `\`. Text after the closing quote is ignored. A quoted value is always a string: `'v = " 42 ; x"'` gives `v: ' 42 ; x'`.
- **Type coercion** (unquoted values only). `true` and `false` (lowercase only) become booleans. A value matching an optional `-`, digits, and an optional `.` followed by digits becomes a number (`-3.5` → `-3.5`). Everything else stays a string, for example `1e3`, `0x10`, `.5`, `TRUE` and the empty value `''`.
- **Duplicates.** A repeated key in the same section keeps the last value. A section header that appears twice adds to the same object.
- **Nested sections.** A dotted section name creates nested objects: `'[a]\nx = 1\n[a.b]\ny = 2'` gives `{ a: { x: 1, b: { y: 2 } } }`.
- **Errors.** Throw a `SyntaxError` whose message contains `line N` (the 1-based line number) for any line that is not blank, a comment, a section header or a key line, for an empty key (`= 5`), and for an empty section name (`[]`). For example `'[a]\noops'` throws with a message containing `line 2`.

Run `node test.mjs` to check your work.
