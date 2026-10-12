Implement `globMatch(pattern, path)` in `glob.mjs`. It returns `true` if the path matches the glob pattern and `false` otherwise. Paths use `/` as the separator. Matching is case-sensitive.

- **Whole path.** The pattern must match the entire path, not a part of it. Characters with no special meaning match themselves: `globMatch('src/app.js', 'src/app.js')` is `true`, `globMatch('app', 'app.js')` is `false`.
- **`*`** matches any sequence of characters, including none, but never `/`. `'*.js'` matches `'app.js'` and `'.js'` but not `'app.ts'` or `'app.json'`. Because `*` stops at `/`, `'*.js'` does not match `'src/app.js'`, and `'src/*'` does not match `'src/a/b'`.
- **`?`** matches exactly one character other than `/`. `'a?c'` matches `'abc'` but not `'ac'`, `'abbc'` or `'a/c'`.
- **`**`** is special only when it is a whole segment: the entire pattern, `**/` at the start, `/**/` in the middle, or `/**` at the end. Such a segment matches zero or more whole path segments: `'a/**/b'` matches `'a/b'`, `'a/x/b'` and `'a/x/y/b'`; `'**/x.js'` matches `'x.js'` and `'p/q/x.js'`; `'a/**'` matches `'a/x'` and `'a/x/y'` but not `'a'`; `'**'` alone matches any path. A `**` that is not a whole segment, as in `'a**b'`, behaves like `*`.
- **Character classes.** `[abc]` matches one character that is `a`, `b` or `c`; `[a-z]` matches one character in that range; a class may combine both, as in `[a-cx]`. `'file[0-9].txt'` matches `'file7.txt'` but not `'fileA.txt'`.
- **Negated classes.** `[!abc]` and `[!a-z]` match one character that is not listed. A class, negated or not, never matches `/`: `'a[!x]b'` matches `'acb'` but not `'axb'` or `'a/b'`.
- **Escaping.** A backslash makes the next pattern character literal: `'\\*.js'` (the JavaScript string for `\*.js`) matches `'*.js'` but not `'a.js'`, and `'\\[a]'` matches `'[a]'` but not `'a'`.
- **Unclosed brackets.** A `[` that has no closing `]` after it is a literal `[`. `globMatch('[ab', '[ab')` is `true`, and `globMatch('x[', 'x[')` is `true`. `globMatch` never throws for such patterns.

Run `node test.mjs` to check your work.
