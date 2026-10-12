# cells

A small spreadsheet formula engine with no dependencies (Node 20+, ES modules).

| Module | What it does |
|---|---|
| `src/errors.mjs` | `FormulaError` (with a spreadsheet error code), `FormulaSyntaxError`, `SheetError` |
| `src/refs.mjs` | cell references (`B12`) and ranges (`A1:C3`) |
| `src/tokenizer.mjs` | formula text to tokens |
| `src/parser.mjs` | tokens to an AST |
| `src/printer.mjs` | AST back to canonical formula text |
| `src/values.mjs` | value conversions and comparison |
| `src/functions.mjs` | built-in functions (`SUM`, `IF`, `LEFT`, ...) |
| `src/evaluator.mjs` | evaluates an AST against a sheet |
| `src/sheet.mjs` | `Sheet`: set, get, display, input, evaluate, ... |
| `src/grid.mjs` | renders part of a sheet as a text grid |

```js
import { Sheet } from './src/sheet.mjs';
const sheet = new Sheet();
sheet.set('A1', '2');
sheet.set('A2', '=A1*10');
sheet.get('A2'); // 20
```

`BEHAVIOR.md` describes the current behaviour in full. Run the tests with `node test.mjs`.
