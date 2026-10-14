Implement `slugify(text, maxLength = 40)` in `slugify.mjs` according to these rules, applied in order:

1. Normalize with Unicode NFKD and remove combining marks (U+0300–U+036F), so `é` becomes `e`.
2. Lowercase.
3. Replace every `&` with ` and `.
4. Replace every run of characters other than `a-z` and `0-9` with a single `-`.
5. Remove leading and trailing `-`.
6. If the result is longer than `maxLength`: cut it to the first `maxLength` characters. If the character right after the cut is a letter or digit (the cut split a word) and the cut part contains a `-`, drop everything from the last `-` onward. Finally remove any trailing `-`.
7. If the result is empty, return `n-a`.

`bash check.sh` runs the existing tests.
