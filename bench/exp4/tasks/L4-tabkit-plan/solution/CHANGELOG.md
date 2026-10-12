# Changelog

## Unreleased

- Item 1: Added `median` and the `median` aggregate.
- Item 2: Added `distinct`.
- Item 3: Added `renameColumns`.
- Item 4: Added `fillMissing`.
- Item 5: Added `take`.
- Item 6: Added `toMarkdown`.
- Item 7: `parseCsv` and `stringifyCsv` accept a `delimiter` option.
- Item 8: Added `innerJoin`.
- Item 9: Added `leftJoin`.
- Item 10: Added `pivot`.
- Item 11: Added `percentile`.
- Item 12: Added `addColumn`.
- Item 13: `sortBy` sorts descending for keys starting with `-`.
- Item 14: Added `toJson` and `fromJson`.
- Item 15: Added `validateTable`.

## 0.9.0

- Added `describe` and the `--format describe` command-line option.
- Added date helpers: `parseDate`, `daysBetween`, `addDays`, `weekday`.

## 0.8.0

- `formatTable` shows a row count and cuts long values with `…`.
- `groupBy` accepts `'count'` for the number of rows in a group.
