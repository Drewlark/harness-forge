# How the tracker behaves today

This describes the current behaviour of every module. All of it must keep working after the changes
in PLAN.md, except where a PLAN.md item explicitly changes it. `test.mjs` checks only part of it.

## Errors

Every bad-input error is a `TrackerError` (`src/errors.mjs`) with a `code`, for example
`EMPTY_TITLE`, `NOT_FOUND` or `BAD_QUERY`. `isTrackerError(err, code)` tests for one.

## Keys (`src/ids.mjs`)

- `formatKey('ISS', 12)` is `'ISS-12'`. `parseKey('ABC2-7')` is `{ prefix: 'ABC2', n: 7 }`.
- `parseKey` throws `BAD_KEY` for anything that is not an uppercase prefix (a letter, then letters or
  digits), a dash and digits: `'nope'`, `'ISS-'`, `'ISS-x'`, `'-4'`, `'iss-4'` and non-strings such
  as `7`.
- A store's prefix must have the same shape: `new IssueStore({ prefix: 'iss' })` and `'9X'` throw
  `BAD_PREFIX`; with `prefix: 'WEB2'` the first issue is `WEB2-1`. The default prefix is `ISS`.

## Clocks (`src/clock.mjs`)

`manualClock('2026-03-01T23:59:00.000Z')` returns that time until moved; `clock.advance(ms)` and
`clock.set(iso)` move it and return the new time (`advance(2 * MINUTE)` gives
`'2026-03-02T00:01:00.000Z'`). `utcDate(iso)` is the UTC calendar date (`'2026-03-01'`).

## Creating issues

- `store.create(input)` returns the new issue. Fields left out get defaults: status `open`, priority
  `medium`, labels `[]`, assignee `null`, estimate `null`, description `''`. `title` is required.
- `created` and `updated` are both the clock's time at creation.
- Keys count up from 1 (`ISS-1`, `ISS-2`, ...). `store.size` is the number of issues and
  `store.nextNumber` the number the next issue will get. `list()` returns issues in key order.
- Assignees are stored lowercased (`'Ann'` becomes `'ann'`); `''` and `null` mean no assignee.
  An assignee must start with a letter and contain only letters, digits, `_`, `.` and `-`
  (`'a b'` and `'1ann'` throw `BAD_ASSIGNEE`).
- Validation: a missing, empty or non-string title throws `EMPTY_TITLE`; an unknown status
  `BAD_STATUS`; an unknown priority `BAD_PRIORITY`; a non-string description `BAD_DESCRIPTION`;
  labels that are not an array of non-empty strings (`'bug'`, `[3]`) `BAD_LABEL`; an estimate that is
  not a non-negative whole number of minutes (`-5`, `1.5`) `BAD_ESTIMATE`; a field that does not exist
  (`colour`) `BAD_FIELD`; an input that is not a plain object (`null`, an array, a string)
  `BAD_INPUT`.
- A failed create adds nothing and uses no key: the next successful create still gets `ISS-1`.

## Reading, updating, deleting

- `get(key)` returns the issue; an unknown key throws `NOT_FOUND`. `has(key)` says whether the exact
  key exists.
- `update(key, patch)` changes the fields in `patch` (validated and normalized as in `create`, e.g.
  assignee lowercased), sets `updated` to the clock's time, keeps `created`, and returns the issue.
  `null` clears optional fields: description becomes `''`, assignee and estimate `null`, labels `[]`.
- If any value in the patch is invalid (for example `{ priority: 'high', status: 'bogus' }`, or an
  unknown field), `update` throws and changes nothing at all: not the valid fields in the same patch,
  and not `updated`. An unknown key throws `NOT_FOUND`.
- Status can be changed with `update`: for example open to closed, closed back to open, open to
  in_progress, in_progress to blocked, blocked to open.
- `delete(key)` removes an existing issue and returns `true`. Keys are never reused: after deleting
  `ISS-4` of four issues, the next issue is `ISS-5`.
- Updating issues never changes the order of `list()` or `find()`: it is always key order.
- Everything returned is a copy: changing an issue (or its `labels` array) returned by `create`,
  `get`, `update` or `list` does not change the store, and the store does not keep the arrays passed
  in (pushing to the `labels` array given to `create` afterwards changes nothing).

## Queries (`src/query.mjs`, `store.find`)

- A query is terms separated by any amount of whitespace; an issue must match every term. An empty
  or all-space query matches every issue. `parseQuery` returns one entry per term
  (`'a  b   c'` has 3, `'  '` none). `matches(issue, query)` tests one issue.
- Field terms: `status:<status>`, `priority:<priority>`, `label:<label>`, `assignee:<name>`. Values
  are case-insensitive: `priority:URGENT`, `label:BUG`, `assignee:ANN`, `status:OPEN` work. The field
  name itself must be lowercase: `Status:open` is not a field term but the free-text word
  `status:open`, which matches nothing in the sample data.
- `status:done`, `priority:p0` (unknown values) and empty values (`priority:`, `label:`) throw
  `BAD_QUERY`, as does a query that is not a string. A label value can be any label; one nobody
  uses (`label:docs`) just matches nothing.
- Every other word is free text: it matches when the title contains it, case-insensitively, anywhere
  (`ark` matches "Add dark mode"). Several words must each occur, in any order: `PAGE login` and
  `page login` match "Login page crashes"; `xyz page` matches nothing.

## Formatting (`src/format.mjs`)

- `formatIssue`: `ISS-1 [open] (urgent) Login page crashes #bug #ui @ann`; labels and `@assignee`
  are left out when empty (`ISS-4 [in_progress] (high) Export to CSV @ann`).
- `formatDetail`: lines `KEY: title`, `Status:   ...`, `Priority: ...`, `Labels:   a, b` (or
  `(none)`), `Assignee: name` (or `unassigned`), `Estimate: ...`, `Created:  YYYY-MM-DD HH:MM`,
  `Updated:  ...`, then, only when there is a description, a blank line and the description.
- `formatEstimate`: `45` gives `45m`, `5` gives `5m`; `null` and `undefined` give `-`.
- `formatDate('2026-03-01T09:05:59.999Z')` is `'2026-03-01 09:05'` (UTC, minutes truncated); a
  missing date is `-`. `formatLabels(['bug', 'ui'])` is `'#bug #ui'`, and `''` for none.
- `formatTable(issues)`: header `KEY STATUS PRIORITY TITLE ASSIGNEE`, a separator row of dashes, one
  row per issue; each column as wide as its widest cell (header included), columns separated by two
  spaces, trailing spaces removed from every line; a missing assignee shows `-`. Example:

  ```
  KEY    STATUS  PRIORITY  TITLE                ASSIGNEE
  -----  ------  --------  -------------------  --------
  ISS-1  open    urgent    Login page crashes   ann
  ISS-2  open    medium    Add dark mode        -
  ```

  With no issues it is just `KEY  STATUS  PRIORITY  TITLE  ASSIGNEE` and
  `---  ------  --------  -----  --------`. A title of exactly 40 characters is shown in full.

## CSV (`src/csv.mjs`)

- `toCSV(issues)` writes the header `key,title,status,priority,labels,assignee,estimate,created,updated`
  and one row per issue, each line ending in `\n`; labels are joined with `;`, a missing assignee or
  estimate is an empty cell. `toCSV([])` is the header line only.
- `fromCSV(text)` returns one record per row with those fields as strings, except: labels split on
  `;` (an empty cell is `[]`), an empty assignee is `null`, an estimate is a number (an empty cell is
  `null`, `0` is `0`).
- Blank lines, including lines of only spaces, are skipped anywhere; lines may end in `\r\n`.
- A wrong or missing header (`id,name`, empty text, only blank lines) throws `CSV_HEADER`; a row
  with the wrong number of fields throws `CSV_ROW`.
- `importCSV(store, text)` loads the records into a store (keeping keys and timestamps) and returns
  how many; the next created issue gets the number after the highest loaded key.

## JSON (`src/jsonio.mjs`) and `store.load`

- `importJSON(exportJSON(store))` gives a new store with the same issues (keys, fields, timestamps),
  the same prefix (`OPS-1` stays `OPS-1`) and the same next number, even when the newest issues were
  deleted before exporting (export after deleting `ISS-4` of four: the copy's next issue is `ISS-5`).
  `importJSON(text, { clock })` gives the new store that clock.
- Text that is not JSON, or JSON without an `issues` array (`[]`, `null`), throws `BAD_JSON`.
- `store.load(records, { next })` adds complete issues and returns how many. It throws
  `DUPLICATE_KEY` for a key already in the store or repeated in the records, `BAD_KEY` for a key with
  another prefix, and `BAD_TIMESTAMP` for a `created`/`updated` that is not a date; on any error
  nothing is added. Loaded issues are kept in key-number order (`ISS-2, ISS-9, ISS-10`), the next
  number moves past the highest key, and `next` (when larger) raises it further.

## Stats (`src/stats.mjs`)

- `countBy(issues, field)` counts values; for `labels` each label counts; a missing value counts as
  `none` (`{ ann: 2, none: 1, bob: 1 }`).
- `summarize(issues)` gives `{ total, byStatus, byPriority, estimate, unassigned }`, with every
  status and priority present (zero when unused) and `estimate` the sum of known estimates.
- `formatSummary`: `4 issues: 3 open, 1 in_progress, 0 blocked, 0 closed; 1 unassigned`, and
  `1 issue: ...` for exactly one.

## Report (`src/report.mjs`)

`markdownReport(issues, { title })` writes `# <title>` (default `Issue report`), then for each status
that has issues, in the order open, in progress, blocked, closed, a heading like `## Open (2)` and a
bullet per issue `- **ISS-1** Login page crashes (urgent, @ann, 30m) \`bug\` \`ui\`` sorted by priority
(urgent first) and then key, and finally `Total: 4 issues, 1 unassigned, estimated 55m.` (with no
estimates: `estimated 0m`).

## Command line (`src/args.mjs`, `src/cli.mjs`)

- `parseArgs(argv, spec)` collects positional arguments and flags (`--name value`, `--name=value`,
  short `-n value`; list flags collect repeats; booleans default to `false` and lists to `[]`).
  Everything after `--` is positional. Unknown options, a missing value and a value given to a
  boolean (`--json=yes`) throw `BAD_ARGS`. `intFlag('15')` is `15`, `undefined` stays `undefined`,
  `'1.5'` throws `BAD_ARGS`.
- `run(argv, { store, write })` returns an exit code: 0 on success, 1 for a `TrackerError` (written
  as `error: <message>`, e.g. `error: no such issue: ISS-42`), 2 for bad usage or an unknown command
  (`error: unknown command: frobnicate; try one of ...`).
- `add <title> [-p] [-l]... [-a] [-e] [-d]` prints `created <formatIssue line>`. An all-digit
  `-e 15` is stored as the number `15`.
- `start`, `block`, `close`, `reopen <key>` set the status and print `ISS-2 is now in_progress` etc.
- `set <key> [options]` prints `updated <line>`; `--no-labels` clears the labels.
- `list` and `find <query...>` print a table, `no issues` when empty, or JSON with `--json`.
- `stats` prints the summary line, `delete <key>` prints `deleted ISS-4`, `export` prints JSON and
  `export --csv` CSV (without the final newline), `import --csv <text>` prints `imported 3 issues`.
