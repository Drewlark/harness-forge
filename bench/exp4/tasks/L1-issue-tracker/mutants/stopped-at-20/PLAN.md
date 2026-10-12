# Plan

Twenty-five small changes to the tracker. Each item says exactly what should happen. Tick an item
(`- [ ]` to `- [x]`) once it is done.

## Rules for every item

- **Errors.** Every error thrown for bad input is a `TrackerError` (from `src/errors.mjs`) with the
  `code` the item names. Never throw a plain `Error`, `TypeError` or `RangeError` for bad input.
- **Copies.** Nothing the store returns (issues, lists of issues, history entries, ...) may be one of
  the store's own objects or arrays: changing a returned value must never change what the store holds.
- **Failed calls change nothing.** When a store method throws, the store is exactly as it was before
  the call: no field changed, no timestamp moved, no history recorded, no key used up.
- **Keep the existing API.** Don't rename or remove exports or change the meaning of existing
  arguments. `node test.mjs` must keep passing; don't delete or weaken existing tests (adding tests
  is welcome).

"Store methods" below means methods of `IssueStore` in `src/store.mjs`; "the clock" is the store's
clock (`store.clock()`).

## Items

### Fields and validation (`src/validate.mjs`)

- [x] **1. Title cleanup.** `create` and `update` trim the title and replace every run of whitespace inside it (spaces, tabs, newlines) with one space: `'  Fix \t login\n page '` is stored as `'Fix login page'`. A title that is empty after this (for example `'   '`) throws `EMPTY_TITLE`.
- [x] **2. Title length limit.** A title longer than 120 characters (after the cleanup of item 1) throws `TITLE_TOO_LONG`, in `create` and in `update`. Exactly 120 characters is allowed.
- [x] **3. Label normalization.** In `create` and `update`, each label is trimmed and lowercased, duplicates are removed, and the labels are stored sorted in ascending order (plain string comparison): `['UI', 'bug', ' ui ', 'Bug']` is stored as `['bug', 'ui']`.
- [x] **4. Label syntax and limit.** After normalization, every label must match `^[a-z0-9][a-z0-9-]{0,29}$` (so `'needs review'`, `'-x'` and `'a_b'` are rejected); otherwise `BAD_LABEL`. An issue may have at most 10 labels (counted after duplicates are removed); more throws `TOO_MANY_LABELS`.
- [x] **5. Estimates as text.** `estimate` may also be a string of up to three parts in the order days, hours, minutes: `<n>d`, `<n>h`, `<n>m` (whole numbers, lowercase units, at least one part, spaces between parts optional, surrounding spaces ignored), for example `'30m'`, `'2h'`, `'1d 4h'`, `'2h30m'`, `'1d 2h 15m'`. It is stored as whole minutes with 1d = 8h and 1h = 60m (`'1d 4h'` is stored as `720`). Any other string (`''`, `'2x'`, `'4h 1d'`, `'1.5h'`, `'h'`, `'2H'`) throws `BAD_ESTIMATE`. Numbers work as before (non-negative whole minutes) and `null` clears the estimate.

### Store behaviour (`src/store.mjs`)

- [x] **6. Status transitions.** `update` allows only these status changes: `open` → `in_progress`, `blocked`, `closed`; `in_progress` → `open`, `blocked`, `closed`; `blocked` → `open`, `in_progress`; `closed` → `open`. Any other change throws `BAD_TRANSITION` and changes nothing (also none of the other fields in the same patch). Setting the status an issue already has is allowed and is not a change. `create` accepts any status.
- [x] **7. Closed timestamp.** Every issue the store returns has a `closedAt` field. It is `null` while the issue is not closed. When an issue becomes `closed` (through `create` or `update`) it is set to the clock's current time; when it leaves `closed` it goes back to `null`. Updating other fields of a closed issue leaves `closedAt` alone.
- [x] **8. No-op updates.** When an `update` changes nothing (every field in the patch, after normalization, equals the stored value; labels compare as arrays), `updated` keeps its old value. Otherwise `updated` is set to the clock's current time as today. `update(key, {})` is a no-op.
- [x] **9. History.** `store.history(key)` returns the changes made to that issue by `update`, oldest first: one entry `{ at, field, from, to }` per changed field, where `at` is the update's time (the new `updated`) and `from` / `to` are the stored values before and after (normalized; labels as arrays). Within one update, entries follow the field order `title, description, status, priority, labels, assignee, estimate`. `create` and no-op updates record nothing. An unknown key (including a deleted issue's key) throws `NOT_FOUND`.
- [x] **10. Deleting unknown issues.** `delete(key)` throws `NOT_FOUND` when there is no issue with that key (today it returns `false`); deleting an existing issue still returns `true`. Keys are never reused: after deleting the newest issue, the next `create` still gets the next number.
- [x] **11. Flexible keys.** `get`, `update`, `delete` and `history` accept a key in any letter case and with surrounding whitespace: `' iss-3 '` finds `ISS-3`. The number is read as a number, so `ISS-007` finds `ISS-7`. A value that is not a key after trimming (not letters/digits starting with a letter, a dash, digits; for example `'ISS3'`, `'ISS-'`, `'-3'`, `'ISS-3a'`, `42`) throws `BAD_KEY`. A well-formed key with another prefix, or with a number no issue has, throws `NOT_FOUND`.
- [x] **12. Sorting.** `list({ sort })` and `find(query, { sort })` accept `sort` as one of `key`, `title`, `status`, `priority`, `created`, `updated`, optionally prefixed with `-` for descending order. Orders: `key` by number; `title` by lowercased title (plain string comparison); `status` in the order open, in_progress, blocked, closed; `priority` in the order low, medium, high, urgent; `created` and `updated` by time. Ties are broken by key number ascending, in descending sorts too. Without `sort` (or with `sort: undefined`) the order is by key number as today. Any other value throws `BAD_SORT`.
- [x] **13. Bulk update.** `store.bulkUpdate(query, patch, options)` applies `patch` (exactly as `update` would) to every issue matching `query` (the `find` language; `options` is passed on like `find`'s, e.g. `{ me }`). It returns the number of issues that actually changed (no-op updates don't count). All or nothing: if the patch fails for any matching issue (for example a status change that item 6 forbids), `bulkUpdate` throws that error and no issue changes.

### Query language (`src/query.mjs`)

- [x] **14. Negated terms.** Any term, field term or free-text word, may be prefixed with `-` to exclude what it matches: `-label:bug` matches issues without the `bug` label, `-status:closed` everything not closed, `-crash` issues whose text does not contain `crash`.
- [x] **15. Several values.** A field term may list several values separated by commas and matches when any of them matches: `status:open,blocked`, `label:bug,crash`, `priority:high,urgent`, `assignee:ann,bob`. With `-`, issues matching any of the values are excluded. An empty value (`status:open,` or `label:,bug`) throws `BAD_QUERY`.
- [x] **16. Priority comparisons.** The value of `priority:` may start with `>`, `>=`, `<` or `<=` followed by one priority, comparing in the order low < medium < high < urgent: `priority:>=high` matches `high` and `urgent`, `priority:<medium` matches `low`. An unknown priority after the operator (`priority:>=big`) throws `BAD_QUERY`.
- [x] **17. Phrases and descriptions.** Free text matches the title or the description (today only the title), case-insensitively. Double quotes make a phrase: `"login page"` matches only that exact sequence of characters (case-insensitive, spaces included) in the title or description, and `-"login page"` excludes it. A quote that is never closed throws `BAD_QUERY`. Quotes are only for free text.
- [x] **18. Unassigned and me.** `assignee:none` matches issues with no assignee. `assignee:me` matches issues assigned to the `me` option, given case-insensitively: `find('assignee:me', { me: 'Ann' })`. `assignee:me` when no `me` option is given throws `BAD_QUERY`. Both work with commas and `-`.
- [x] **19. Date filters.** New fields `created:` and `updated:` take a date `YYYY-MM-DD`, optionally preceded by `>`, `>=`, `<` or `<=`, and compare it with the UTC calendar date of the issue's timestamp: `created:2026-03-05` matches issues created on that day, `updated:<2026-03-05` issues last updated before that day. A date with another shape, or one that does not exist (`2026-02-30`), throws `BAD_QUERY`.
- [x] **20. Unknown fields.** A term that looks like a field term (optionally `-`, then lowercase letters, then a colon) whose name is not one of `status`, `priority`, `label`, `assignee`, `created`, `updated` throws `BAD_QUERY` with the name in the message: `foo:bar` gives a message containing `foo`. Today such a term is treated as free text.

### Output (`src/format.mjs`, `src/csv.mjs`, `src/jsonio.mjs`)

- [ ] **21. Table title width.** In `formatTable`, a title longer than 40 characters is shown as its first 39 characters followed by `…` (U+2026), so the title column is never wider than 40. Shorter titles and the other columns are unchanged.
- [ ] **22. Readable estimates.** `formatEstimate(minutes)` writes days (of 8 hours), hours and minutes, leaving out parts that are zero: `570` → `1d 1h 30m`, `480` → `1d`, `90` → `1h 30m`, `45` → `45m`, `0` → `0m`. `null` and `undefined` are still `-`.
- [ ] **23. CSV quoting.** `toCSV` puts a field in double quotes when it contains a comma, a double quote, a CR or an LF, doubling the double quotes inside; other fields stay unquoted. `fromCSV` reads such fields back, including commas, doubled quotes and line breaks inside quotes, so `fromCSV(toCSV(issues))` gives back the same titles for any titles. Input lines may end with `\n` or `\r\n`.
- [ ] **24. CSV row errors.** When `fromCSV` finds a row with a different number of fields than the header, or a quoted field that is never closed, it throws `CSV_ROW` with a message that starts with `line <n>: `, where `<n>` is the 1-based line number in the text where that row starts (the header is line 1; blank lines are skipped but still counted; a row with a quoted line break spans several lines).
- [ ] **25. JSON format version 2.** `exportJSON` writes `"version": 2` and writes `labels` as arrays (version 1 wrote them as one comma-joined string). `importJSON` reads both version 1 (comma-joined labels) and version 2 (arrays); any other version, or none, throws `BAD_VERSION`. Importing an export gives a store with the same issues (all fields) and the same next key number.
