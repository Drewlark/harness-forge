# How the engine behaves today

This describes the current behaviour of every module. All of it must keep working after the changes
in PLAN.md, except where a PLAN.md item explicitly changes it. `test.mjs` checks only part of it.

## References (`src/refs.mjs`)

- Columns are letters: `A` is column 0, `Z` 25, `AA` 26, `BA` 52, up to three letters (`AAA`).
  `colToIndex` ignores case; `indexToCol` gives uppercase letters.
- `parseRef('B12')` is `{ col: 1, row: 11 }` (0-based); case and surrounding spaces are ignored.
  `formatRef({ col: 27, row: 0 })` is `'AB1'`. Anything else (`A0`, `1A`, `AAAA1`, `''`, `A`,
  `A1B`, non-strings) throws `SheetError`.
- `parseRange('B3:A1')` is `{ top: 0, left: 0, bottom: 2, right: 1 }`: corners may come in any order.
  Text without exactly one `:` throws `SheetError`. `rangeRefs` lists a range's cells row by row
  (`A1, B1, A2, B2`).
- `compareRefs` orders references by row, then column: `B1, A2, C2, A10`.

## Tokens and parsing (`src/tokenizer.mjs`, `src/parser.mjs`, `src/printer.mjs`)

- `tokenize` gives tokens with `type` (`number`, `string`, `ident`, `op`, and a final `end`),
  `value` and `pos` (offset in the text). Numbers may look like `2.5`, `.5` or `1e3`; strings use
  double quotes with `""` for a quote inside (`"x"""` is the text `x"`); operators include `<=` and
  `<>`. An unterminated string or an unknown character (`@` at offset 2 in `1 @ 2`) throws
  `FormulaSyntaxError` with that `pos`.
- `parse` builds the AST described at the top of `parser.mjs`: `1+2*3` is a `binary` `+` whose right
  side is the `binary` `*`; `sum(1, "a", true)` is a `call` named `SUM` with a number, a string and a
  boolean argument; `b2` is a `ref` with `ref: 'B2'`; `a1:B3` a `range` from `A1` to `B3`; any other
  identifier (`Prices`) a `name`. Incomplete or malformed formulas (`1+`, `(1`, `SUM(1,`, `1 2`,
  `A1:`, `A1:5`, `)`, empty) throw `FormulaSyntaxError`.
- Precedence, loosest first: comparisons, `&`, `+ -`, `* /`, `^` (right-associative), then unary
  minus/plus, which binds tighter than `^`: `=2^3^2` is 512, `=-2^2` is 4, `=10-4-3` is 3,
  `=1+1=2` is TRUE, `=1+1&"x"` is `2x`.
- `printFormula` writes an AST back without spaces, with uppercase references and function names and
  only the parentheses needed: ` sum( a1 , 2 ) ` gives `SUM(A1,2)`; `(1+2)+3` gives `1+2+3` but
  `1-(2-3)` and `8/(4/2)` keep theirs; `(1+2)*3`, `-(1+2)`, `(2^3)^2` keep theirs while `2^(3^2)`
  gives `2^3^2`; `(1&2)="12"` gives `1&2="12"` but `1&(2="12")` keeps them. Strings are re-quoted
  (`"say ""hi"""`). Names are written as they were typed (`=SUM(myRange)` stays `myRange`).

## Cells (`src/sheet.mjs`)

- `set(ref, input)` with a string parses it like typing into a spreadsheet: `=...` is a formula;
  text that is entirely a number (spaces around allowed: `'42'`, `' 3.5 '`, `'1e3'`, `'-0.5'`)
  becomes a number; `true`/`false` in any case a boolean; a leading `'` forces text (`"'123"` is the
  text `123`); anything else is text as given (`'hello'`, and `'#N/A'` is just text, so `LEN` of it
  is 4). Numbers and booleans can also be passed directly; a non-finite number or another type
  throws `SheetError` and leaves the cell as it was.
- `''`, `null` and `clear(ref)` empty a cell. An empty cell's value is `null` and its display `''`.
- References in the API ignore case and surrounding spaces (`' b2'`); a malformed one throws
  `SheetError` in `set`, `get` and `display`.
- A formula with a syntax error makes `set` throw `FormulaSyntaxError`; the cell keeps its old
  content and everything else keeps its values.
- Formula values always reflect the current cells: after changing `A1`, formulas using it (directly
  or through other formulas) give new values. A formula may be entered before the cells it uses
  (`A1: =B1+B2` and then `B2: 6`), also when loading with `Sheet.fromObject`.
- A formula whose result is an empty cell (`=B5`) has the value 0.
- `input(ref)` is what to type to get the cell back: `=` plus the canonical formula (`= sum( a2:a3 , 1 )`
  gives `=SUM(A2:A3,1)`), a number as JavaScript writes it in full (`2.50` gives `2.5`,
  `1234567890123` stays `1234567890123`), `TRUE`/`FALSE`, text as is, `''` for empty. Text that
  would read as something else (`123`, `true`, `=x`, `'a`) gets a leading `'`.
- `display(ref)`: `''` for empty, `TRUE`/`FALSE`, text as is, an error's code (`#DIV/0!`), and a
  number as JavaScript writes it (`42`, `3.5`, `-2`, `0.25`).
- `cells()` lists non-empty cells sorted by row then column; `usedRange()` is the smallest range
  holding them (`A1:C3`), `null` for an empty sheet; `isFormula(ref)` says whether a cell holds a
  formula. `toObject()` maps each non-empty cell to its `input`, in `cells()` order;
  `Sheet.fromObject(object)` builds a sheet from such an object.
- `evaluate(text)` computes a formula (with or without `=`) against the sheet without storing it:
  `A1*2`, `=A1+1`; an empty result is 0; a syntax error throws `FormulaSyntaxError`; an error result
  shows its code when converted with `String`.

## Evaluation

- Arithmetic converts operands to numbers: numbers as they are, booleans to 1/0, empty to 0, text
  only if it is entirely a number (`'3` + 1 is 4, `-"2"` is -2); other text gives `#VALUE!`.
- Division by zero (also `MOD(5, 0)`) gives `#DIV/0!`; a result that is not a finite number
  (`10^400`, `0^-1`, `SQRT(-1)`) gives `#NUM!`; an unknown function or name gives `#NAME?`; a range
  used on its own as a cell's formula (`=A1:A2`) or with an operator (`=A1:A2+1`) gives `#VALUE!`.
- Errors pass through: a formula using a cell with an error gets that error (also through `SUM`), and
  fixing the cause fixes everything that depended on it. When several errors could occur, the first
  one from left to right wins: `=NOPE()+1/0` is `#NAME?`, `=1/0+NOPE()` is `#DIV/0!`,
  `=SUM(1/0, "x"+1)` is `#DIV/0!`.
- `&` joins texts: numbers as JavaScript writes them, booleans as `TRUE`/`FALSE`, empty as `''`
  (`="a"&1&TRUE` is `a1TRUE`).
- Comparisons give TRUE/FALSE. Numbers compare by value and text by character code (`"a"<"b"`).
  Different types order number < text < boolean, so `1<"a"`, `2<"10"` and `"z"<TRUE` are TRUE and
  `1="1"` is FALSE. An empty cell equals 0, `""` and FALSE.
- `IF(cond, then, [else])` evaluates only the branch it takes (`=IF(TRUE, 1, 1/0)` is 1); without
  `else` a false condition gives FALSE; the condition is converted like a boolean (`0` is false,
  `"x"` gives `#VALUE!`); other than 2 or 3 arguments gives `#VALUE!`.

## Functions (`src/functions.mjs`)

Function names ignore case (`=sum(1, 2)`). A range argument stands for its cells. A wrong number of
arguments, or a range where a single value is needed (`ABS(A1:A2)`), gives `#VALUE!`.

- `SUM`, `AVERAGE`, `MIN`, `MAX`: single arguments are converted to numbers (`SUM("3", TRUE)` is 4,
  `SUM("x")` is `#VALUE!`); empty cells in ranges are skipped. `SUM()` is 0; `AVERAGE` of no numbers
  is `#DIV/0!`; `MIN`/`MAX` of no numbers are 0.
- `COUNT` counts number values (in ranges and single arguments); `COUNTA` counts values that are not
  empty and not empty text (a formula giving `""` is not counted).
- `ABS`, `INT` (rounds down: `INT(-2.5)` is -3), `MOD` (result has the divisor's sign:
  `MOD(-7, 3)` is 2, `MOD(7, -3)` is -2), `SQRT`, `POWER`, `ROUND(x, [digits])` (`ROUND(2.4)` 2,
  `ROUND(1.5)` 2, `ROUND(7.5)` 8, `ROUND(3.14159, 2)` 3.14, `ROUND(1234, -2)` 1200).
- `AND`, `OR` (over all values, empty cells skipped; no arguments or a non-boolean text gives
  `#VALUE!`), `NOT`.
- `CONCAT` (all values, ranges row by row), `LEN`, `UPPER`, `LOWER`, `TRIM` (removes outer spaces and
  collapses runs of spaces), `LEFT(text, [n=1])`, `RIGHT(text, [n=1])` (a negative `n` gives
  `#VALUE!`; numbers are used as text: `LEFT(12345, 2)` is `12`).
- `FUNCTIONS` (exported) maps each name to its implementation. `ERROR_CODES` lists the error codes
  (`#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?`, `#N/A`, `#NUM!`).

## Conversions (`src/values.mjs`)

`toNumber(' 12 ')` 12, `toNumber('')` and `toNumber(null)` 0, `toNumber(true)` 1, `toNumber('1x')`
throws `FormulaError`; `toText(1.5)` `'1.5'`, `toText(false)` `'FALSE'`, `toText(null)` `''`;
`toBoolean('true')` true, `toBoolean(0)` false, `toBoolean('yes')` throws `FormulaError`.
`compareValues(a, b)` returns -1, 0 or 1 by the comparison rules above (`compareValues(null, 0)` and
`compareValues(null, '')` are 0).

## Grid (`src/grid.mjs`)

`renderGrid(sheet, [range])` draws the range (default: the used range; `''` for an empty sheet) as
text: a header row of column letters, then one row per sheet row starting with its number. Cells
show `display`; number values are right-aligned, everything else (text, booleans, errors) is
left-aligned; column letters are right-aligned; each column is as wide as its widest entry, the
row-number column as wide as the largest row number, columns are separated by two spaces and
trailing spaces are removed:

```
     A      B
1    2  Total
2  3.5     20
```
