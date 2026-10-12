Implement `slugify(str)` in `slugify.mjs`, which turns a title into a URL slug. Apply these steps in order:

1. Normalize the string with Unicode **NFKD** (`str.normalize('NFKD')`) and remove all combining diacritical marks (U+0300–U+036F). So `"Crème"` → `"Creme"`, `"ﬁ"` → `"fi"`.
2. Convert to lowercase.
3. Replace every run of one or more characters that are not `a`–`z` or `0`–`9` with a single hyphen `-`.
4. Remove leading and trailing hyphens.
5. **Maximum length 50.** If the slug is longer than 50 characters, shorten it, cutting at a hyphen boundary when possible:
   - let `head` be the first 50 characters;
   - if the character right after `head` (index 50) is a hyphen, the result is `head` (the cut falls exactly between words);
   - otherwise, if `head` contains a hyphen, the result is `head` up to (not including) its last hyphen — the partial last word is dropped;
   - otherwise (a single word longer than 50 characters) the result is `head`.

The result never starts or ends with a hyphen and may be the empty string (e.g. `slugify("!!!")` is `""`). A non-string argument throws `TypeError`.

Run `node test.mjs` to check your work.
