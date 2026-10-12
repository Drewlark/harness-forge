Implement `get(doc, pointer)` and `set(doc, pointer, value)` in `pointer.mjs`, following RFC 6901 (JSON Pointer).

**Pointer syntax.** `""` is the whole document. Any other pointer must start with `/` and is split on `/` into reference tokens (`"/"` is the single token `""`; `"/a//b"` is `a`, `""`, `b`). In each token decode `~1` → `/`, then `~0` → `~` (so `"~01"` becomes `"~1"`). A non-empty pointer not starting with `/`, or a `~` not followed by `0`/`1`, throws `SyntaxError`.

**Resolving a token** against the current value:
- Plain object: the token is a key; only *own* properties exist (`"/toString"` on `{}` does not).
- Array: the token must be `0` or a positive integer without leading zeros (`"01"`, `"-1"`, `"1.5"` are invalid). An invalid token or out-of-range index throws `RangeError`. `-` is allowed only as the final token of `set`; elsewhere it throws `RangeError`.
- Anything else (string, number, `null`, …): throws `ReferenceError`.

**`get`** returns the referenced value. A missing object key throws `ReferenceError`.

**`set`** returns a new document with the location set to `value`. Never mutate `doc` or anything inside it (unchanged subtrees may be shared). `set(doc, "", v)` returns `v`. The final token:
- on an object: adds or replaces that key;
- on an array: index `< length` replaces that element; index `== length` or `-` appends; index `> length` throws `RangeError`.

Earlier tokens must resolve exactly as in `get` (`set` never creates intermediate containers). Arrays stay arrays.

Run `node test.mjs` to check your work.
