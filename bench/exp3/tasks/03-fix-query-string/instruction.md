`querystring.mjs` has bugs. Please make `parse` and `stringify` follow this spec exactly.

**`parse(text)`** returns a plain object built from a URL query string.

- A single leading `?` is ignored. The text is split on `&`, and empty segments are skipped: `parse('?a=1&&b=2')` is `{ a: '1', b: '2' }`.
- Each segment is split at its first `=` into key and value; the value may itself contain `=`. A segment without `=` has the value `''`: `parse('flag&x=a=b')` is `{ flag: '', x: 'a=b' }`.
- Keys and values are decoded the same way: first every `+` becomes a space, then percent escapes are decoded (as `decodeURIComponent` does). So `parse('q=a+b%2Bc')` is `{ q: 'a b+c' }` and `parse('na%20me=x')` is `{ 'na me': 'x' }`.
- If a key or value contains an invalid percent sequence, that key or value is kept as it is after the `+` step, without throwing: `parse('x=100%&y=%zz+1')` is `{ x: '100%', y: '%zz 1' }`.
- A key that appears more than once gives an array of all its values in the order they appear: `parse('a=1&a=2&a=3')` is `{ a: ['1', '2', '3'] }`. A key that appears once gives a plain string.
- A key ending in `[]` (after decoding) has the `[]` removed and always gives an array, even with one value: `parse('a[]=1')` is `{ a: ['1'] }`, and `parse('a=1&a[]=2')` is `{ a: ['1', '2'] }`.

**`stringify(obj)`** is the reverse. It writes the object's own keys in their insertion order, joined with `&`.

- Strings are written as `key=value`; numbers and booleans are converted with `String()`: `stringify({ n: 5, ok: true })` is `'n=5&ok=true'`.
- An array value is written as one `key=value` pair per element, in array order, with no brackets: `stringify({ a: ['1', '2'] })` is `'a=1&a=2'`.
- Keys whose value is `null` or `undefined`, and keys whose value is an empty array, are left out entirely.
- Keys and values are encoded with `encodeURIComponent`, except that a space is written as `+`: `stringify({ 'a b': 'x&y=z' })` is `'a+b=x%26y%3Dz'`, and a literal `+` becomes `%2B`.

Run `node test.mjs` to check your work.
