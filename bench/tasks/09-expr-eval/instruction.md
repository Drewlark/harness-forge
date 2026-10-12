Implement `evaluate(expr)` in `expr.mjs`. It takes a string containing an arithmetic expression and returns its value as a JavaScript number.

**Grammar** (whitespace — spaces, tabs, newlines — may appear between tokens and is ignored):

```
expr    := term (("+" | "-") term)*          left-associative
term    := unary (("*" | "/" | "%") unary)*  left-associative
unary   := "-" unary | power
power   := primary ("^" unary)?              right-associative
primary := number | "(" expr ")"
number  := digits ("." digits)?              e.g. 7, 42, 3.25
```

Consequences:
- `^` binds tighter than unary minus: `-2^2` is `-4`, `(-2)^2` is `4`.
- `^` is right-associative: `2^3^2` is `512`. The exponent may be negated: `2^-1` is `0.5`.
- Unary minus can repeat: `--3` is `3`, `4 - -2` is `6`. There is no unary plus.
- `.5`, `5.`, `1.2.3`, adjacent numbers (`1 2`) and implicit multiplication (`2(3)`) are invalid.

Semantics: `+ - * /` as in JavaScript; `%` is JavaScript's remainder (`-7 % 3` is `-1`); `a ^ b` is `a ** b`.

**Errors**
- Input not matching the grammar (including empty/whitespace-only input, unknown characters, unbalanced parentheses, `()`) throws `SyntaxError`.
- `/` or `%` whose right operand evaluates to 0 throws `RangeError`.
- The whole input is syntax-checked before anything is evaluated, so malformed input always throws `SyntaxError`, even if it also divides by zero (e.g. `1 / 0 +`).

Run `node test.mjs` to check your work.
