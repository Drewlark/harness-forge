# tabkit

A small table toolkit with no dependencies: CSV in and out, selecting, sorting, grouping, statistics
and plain-text formatting. A table is a plain value `{ columns: string[], rows: object[] }`; no
function changes a table it is given.

```js
import { parseCsv, coerce, groupBy, sortBy, formatTable } from './src/index.mjs';
import { readFileSync } from 'node:fs';

const sales = coerce(parseCsv(readFileSync('fixtures/sales.csv', 'utf8')));
const byRegion = groupBy(sales, 'region', { orders: 'count', units: ['sum', 'qty'] });
console.log(formatTable(sortBy(byRegion, 'region')));
```

There is also a command line, `node src/cli.mjs <file.csv> [--select a,b] [--where col=value]
[--sort col] [--limit n] [--types] [--format table|csv|describe]`.

Tests: `node tests/run.mjs`. `BEHAVIOR.md` describes the behavior in detail.

## API

Everything exported from `src/index.mjs`, sorted by name.

| Name | Defined in | What it does |
|---|---|---|
| `AGGREGATES` | `src/aggregate.mjs` | Names of the aggregates `aggregate` and `groupBy` accept. |
| `TYPES` | `src/types.mjs` | Column type names: number, boolean, date, string. |
| `addColumn` | `src/table.mjs` | Adds a column computed from each row. |
| `addDays` | `src/dates.mjs` | Date n days later (or earlier). |
| `aggregate` | `src/aggregate.mjs` | One aggregate over a list of values. |
| `coerce` | `src/types.mjs` | Converts columns to types (inferred or given). |
| `coerceValue` | `src/types.mjs` | Converts one value to a type. |
| `column` | `src/table.mjs` | The values of one column. |
| `createTable` | `src/table.mjs` | Builds a table from column names and row objects. |
| `daysBetween` | `src/dates.mjs` | Whole days from one date to another. |
| `describe` | `src/describe.mjs` | Overview table of another table's columns. |
| `distinct` | `src/select.mjs` | Keeps the first row of each distinct combination of columns. |
| `exclude` | `src/select.mjs` | Drops columns. |
| `fillMissing` | `src/table.mjs` | Replaces null values with per-column defaults. |
| `formatTable` | `src/format.mjs` | Text grid of a table with a row count. |
| `formatValue` | `src/format.mjs` | Display text for one value. |
| `fromArrays` | `src/table.mjs` | Builds a table from column names and value arrays. |
| `fromJson` | `src/json.mjs` | A table from toJson's JSON text. |
| `groupBy` | `src/aggregate.mjs` | Groups rows and aggregates each group. |
| `inferType` | `src/types.mjs` | Guesses a column's type from its values. |
| `innerJoin` | `src/join.mjs` | Rows of two tables joined on a key column. |
| `leftJoin` | `src/join.mjs` | Like innerJoin, keeping unmatched left rows. |
| `mean` | `src/stats.mjs` | Mean of numbers, ignoring null. |
| `median` | `src/stats.mjs` | Median of numbers, ignoring null. |
| `parseCsv` | `src/csv.mjs` | CSV text to a table. |
| `parseDate` | `src/dates.mjs` | Parses and checks a YYYY-MM-DD date. |
| `percentile` | `src/stats.mjs` | Percentile of numbers with linear interpolation. |
| `pivot` | `src/reshape.mjs` | Spreads one column's values into columns. |
| `renameColumns` | `src/table.mjs` | Renames columns, keeping their order. |
| `select` | `src/select.mjs` | Keeps some columns, in a given order. |
| `sortBy` | `src/select.mjs` | Stable sort by one or more columns. |
| `stringifyCsv` | `src/csv.mjs` | A table to CSV text. |
| `sum` | `src/stats.mjs` | Sum of numbers, ignoring null. |
| `summarize` | `src/stats.mjs` | count, nulls, min, max, mean and sum of a number column. |
| `take` | `src/select.mjs` | A slice of rows: n rows from an offset. |
| `toArrays` | `src/table.mjs` | A table as arrays: columns, then rows. |
| `toJson` | `src/json.mjs` | A table as compact JSON text. |
| `toMarkdown` | `src/format.mjs` | A table as a Markdown table. |
| `validateTable` | `src/validate.mjs` | Lists rows that break a schema. |
| `weekday` | `src/dates.mjs` | Three-letter weekday of a date. |
| `where` | `src/select.mjs` | Keeps rows matching a function or column values. |
