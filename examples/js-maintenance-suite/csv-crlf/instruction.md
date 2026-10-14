Users report two problems with `parseCsv` in `csv.mjs`:

1. Input with blank lines (including lines that contain only spaces) produces bogus rows.
2. Files saved on Windows (CRLF line endings) produce values and keys with stray `\r` characters.

Fix the parser so both cases work and existing behaviour is otherwise unchanged. Do not add dependencies. `bash check.sh` runs the existing tests.
