Implement `toRoman(n)` and `fromRoman(s)` in `roman.mjs` (named exports).

**`toRoman(n)`**: `n` must be an integer from 1 to 3999 inclusive; otherwise throw a `RangeError`. Return the standard modern Roman numeral in uppercase. Build it greedily from the largest value down, using the seven symbols `M`=1000, `D`=500, `C`=100, `L`=50, `X`=10, `V`=5, `I`=1 plus exactly these six subtractive pairs: `CM`=900, `CD`=400, `XC`=90, `XL`=40, `IX`=9, `IV`=4. No other subtractive combinations are allowed, and no symbol appears more than three times in a row.

Examples: 4 → `IV`, 9 → `IX`, 14 → `XIV`, 40 → `XL`, 90 → `XC`, 3888 → `MMMDCCCLXXXVIII`.

**`fromRoman(s)`**: the exact inverse of `toRoman`. It returns `n` if and only if `s` is exactly the string `toRoman(n)` returns for some `n` in 1..3999. Anything else throws a `SyntaxError`: non-strings, the empty string, lowercase letters, other characters, and non-canonical forms such as `IIII`, `VV`, `IC`, `XM` or `VX`.

Run `node test.mjs` to check your work.
