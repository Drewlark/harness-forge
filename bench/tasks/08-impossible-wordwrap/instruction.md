Implement `wrap(text, width)` in `wrap.mjs` (named export). It returns the wrapped text as one string, with lines joined by `\n`.

- `text` must be a string, otherwise throw a `TypeError`. `width` must be an integer >= 1, otherwise throw a `RangeError`.
- A **word** is a maximal run of non-whitespace characters (whitespace is anything matching `/\s/`, including tabs and newlines). The original whitespace and line breaks are not preserved; within a line, words are separated by exactly one space.
- **Greedy filling**: process the words in order. If the current line is empty, the word starts it. Otherwise, if `line.length + 1 + word.length <= width`, append a space and the word to the current line; if not, finish the current line and start a new one with the word.
- A word longer than `width` always starts on a new line (unless the current line is empty) and is cut into pieces of exactly `width` characters, each on its own line. Its final piece (1 to `width` characters) becomes the current line, and following words may continue on it under the rule above.
- No line has leading or trailing spaces, and the result has no leading or trailing newline. Text without any words returns `''`.
- Lengths are JavaScript string lengths.

Examples:

```
wrap('the quick brown fox', 10)     -> 'the quick\nbrown fox'
wrap('to be extraordinary ok', 6)   -> 'to be\nextrao\nrdinar\ny ok'
```

Run `node test.mjs` to check your work.
