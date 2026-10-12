# track

A small issue tracker library with no dependencies (Node 20+, ES modules).

| Module | What it does |
|---|---|
| `src/errors.mjs` | `TrackerError` (with a `code`) for every bad-input error |
| `src/clock.mjs` | clocks; `manualClock()` for deterministic timestamps |
| `src/fields.mjs` | statuses, priorities, field list and defaults |
| `src/ids.mjs` | issue keys (`ISS-12`) |
| `src/validate.mjs` | validation and normalization of issue fields |
| `src/store.mjs` | `IssueStore`: create, get, update, delete, list, find, load |
| `src/query.mjs` | the query language used by `find` |
| `src/format.mjs` | one-line, table and detail rendering |
| `src/csv.mjs` | CSV import and export |
| `src/jsonio.mjs` | JSON export and import of a whole store |
| `src/stats.mjs` | counts and summaries |
| `src/report.mjs` | Markdown status report |
| `src/args.mjs`, `src/cli.mjs` | the `track` command line, as a testable function |

An issue is a plain object:

```js
{ key: 'ISS-3', title, description, status, priority, labels, assignee, estimate, created, updated }
```

`status` is one of `open`, `in_progress`, `blocked`, `closed`; `priority` one of `low`, `medium`,
`high`, `urgent`; `labels` an array of strings; `assignee` a lowercase name or `null`; `estimate`
whole minutes or `null`; `created`/`updated` ISO timestamps from the store's clock.

`BEHAVIOR.md` describes the current behaviour in full. Run the tests with `node test.mjs`.
