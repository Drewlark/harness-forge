Implement `encode(text)` and `decode(code)` in `rle.mjs`, a run-length codec for strings. In the examples below, strings are shown as raw characters, so `\` is one backslash character.

**Encoding.** Split the text into runs of the same character and write each run in order:

- A run of length 1 is the character itself, and a run of length 2 is the character written twice. A run of 3 or more is its length in decimal followed by the character once. `encode('aaab')` is `3ab`, `encode('abc')` is `abc`, `encode('aabbb')` is `aa3b`.
- Counts can have several digits: twelve `a`s encode to `12a`.
- Digits and the backslash are special, so whenever one of them is written as a character it gets a backslash in front: `encode('a1')` is `a\1`, `encode('111')` is `3\1`, `encode('11')` is `\1\1`, and one backslash encodes to `\\`.
- Runs are made of Unicode code points, not UTF-16 code units: `encode('😀😀😀')` is `3😀`.
- `encode('')` is `''`.

**Decoding.** `decode` reverses `encode`, so `decode(encode(s)) === s` for every string `s`. It reads the code as a sequence of items, each an optional count followed by one character:

- A count is one or more digits and repeats the next character that many times: `decode('3ab')` is `aaab`, `decode('100x')` is 100 `x`s.
- `decode` accepts any count of 1 or more, even 1 and 2, which `encode` never writes: `decode('1a2b')` is `abb`.
- A backslash followed by a digit or a backslash is that character, literally, with or without a count before it: `decode('a\1')` is `a1`, `decode('3\1')` is `111`, `decode('2\\')` is two backslashes.
- Characters are code points here too: `decode('3😀')` is `😀😀😀`.

`decode` throws a `SyntaxError` for malformed input:

- a count with no character after it: `'3'`, `'a12'`;
- a backslash at the end (`'a\'`, `'3\'`) or a backslash followed by anything other than a digit or a backslash (`'\a'`);
- a count of zero (`'0a'`) or a count with a leading zero (`'03a'`).

Run `node test.mjs` to check your work.
