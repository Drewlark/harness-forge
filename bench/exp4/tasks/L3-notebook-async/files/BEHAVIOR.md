# How notebook-store behaves today

This describes the behavior of the public API in `index.mjs` as it is now. Every function except
`slugify` returns a Promise. Failures are always delivered as a rejected Promise with an `Error`
whose message is quoted below; no function throws synchronously.

## Opening and closing

- `open(dir, options)` opens the notebook in `dir`. Options: `create` (default `true`), `name`,
  `clock` (a function returning milliseconds, default `Date.now`).
- With `create: true` the directory (and parents) is created if needed, together with
  `notebook.json`, the `notes/` directory and a `.lock` file. `notebook.json` holds
  `{ "version": 1, "name": ..., "maxTitle": 120, "defaultFormat": "json" }`.
- The notebook name defaults to the directory's base name (`open('/tmp/Work Notes')` is named
  `Work Notes`). `options.name` only applies when the notebook is created; reopening keeps the
  stored name.
- `open('')` rejects with `dir is required`; a `clock` that is not a function rejects with
  `clock must be a function`.
- `create: false` on a missing directory, or on a directory without `notebook.json`, rejects with
  `not a notebook: <dir>` (and creates nothing, and leaves no lock behind).
- A `notebook.json` whose version is not 1 rejects with `unsupported notebook version: <version>`.
- While a notebook is open its `.lock` exists; opening it again rejects with
  `notebook is locked: <dir>`.
- If `open` fails after it has taken the lock (for example `catalog.json` is corrupt: not valid JSON
  gives `invalid JSON in catalog.json`, a non-integer `nextId` or missing `entries` gives
  `corrupt catalog`), it removes the lock again before rejecting, so the lock is never left behind.
- `close(nb)` saves the catalog and removes the lock, resolving to `undefined`. Closing again is
  fine and does nothing.
- After `close`, every other operation rejects with `notebook is closed`.
- Ids continue across close and reopen: they come from `catalog.json`'s `nextId`.

## Notes

- `addNote(nb, { title, body?, tags? })` resolves to the stored note
  `{ id, title, body, tags, created, updated }`. `created` and `updated` are ISO strings from the
  clock. Ids are 1, 2, 3, ... and are never reused, even after a note is removed.
- The title is trimmed; `body` defaults to `''` and `tags` to `[]`.
- Tags are normalized: trimmed, lowercased, one leading `#` removed, repeats dropped (first-seen
  order kept): `['#Work', 'work', ' Home ']` becomes `['work', 'home']`. A valid tag is a letter or
  digit followed by letters, digits and dashes. Anything else rejects with `invalid tag: <raw>`
  (the raw value as given). `tags` that is not an array rejects with `tags must be an array`.
- An empty title rejects with `title is required`; a title longer than `maxTitle` (120)
  characters rejects with `title is longer than 120 characters`. Unknown fields reject with
  `unknown field: <name>`; a non-object rejects with `note must be an object`.
- A rejected `addNote` changes nothing and does not use up an id.
- Each note is stored as `notes/<id>.json`, pretty-printed JSON (2 spaces) with a trailing newline.
  Files are written to a temporary file first and then renamed into place.
- `getNote(nb, id)` resolves to the note, or rejects with `note not found: <id>`. A note file that
  is not valid JSON rejects with `invalid JSON in <id>.json`; this error also comes out of
  everything that reads that note (`listNotes`, `search`, `exportNotes`, `stats`, ...). A note in
  the catalog whose file is gone gives `note not found: <id>` the same way.
- `updateNote(nb, id, patch)` changes only the given fields among `title`, `body`, `tags` (validated
  like `addNote`), sets `updated` from the clock, keeps `created`, and resolves to the updated note.
  Checks happen in this order: patch is an object (`patch must be an object`), no unknown fields
  (`unknown field: <name>`), the note exists (`note not found: <id>`), then the values. A rejected
  update changes nothing.
- `removeNote(nb, id)` deletes the note file and its catalog entry and resolves to the id; an
  unknown id rejects with `note not found: <id>`.

## Listing

- `listNotes(nb, filter?)` resolves to full notes in id order. `filter.tag` keeps notes with that tag,
  normalized like other tags (`'FRUIT'` and `'#fruit'` both match `fruit`; an invalid tag rejects).
- `filter.sort`: `'id'` (default), `'title'` (case-insensitive, ties by id) or `'updated'` (newest
  first, ties by id). Anything else rejects with `unknown sort: <sort>`.
- `filter.limit` (a positive integer) keeps the first n after sorting; otherwise rejects with
  `limit must be a positive integer`.

## Tags

- `tagNote(nb, id, tag)` adds a normalized tag at the end of the note's tags and resolves to the
  note. If the note already has the tag, nothing is written at all (no file write, no new
  `updated`, no journal event) and it resolves to the unchanged note.
- `untagNote(nb, id, tag)` removes the tag, or rejects with `note <id> has no tag <tag>`.
- For both, the tag is checked first (`invalid tag: <raw>`, even on a closed notebook), then that
  the notebook is open, then that the note exists (`note not found: <id>`).
- `listTags(nb)` resolves to `[{ tag, count }]`, most used first, ties by tag name; `[]` when
  there are no tags.
- `renameTag(nb, from, to)` renames the tag on every note that has it, merging when a note already
  has `to` (`['house', 'home']` renamed home to house gives `['house']`), and resolves to the number
  of notes changed. All changed notes get the same `updated` time, the catalog is saved once and
  exactly one journal event `rename-tag` (with id `null`) is written. An unused `from` rejects
  with `unknown tag: <from>`; renaming a tag to itself resolves to 0. Both tags are checked first.

## Search

- `search(nb, query, options?)` finds notes containing every word of the query. Words are runs of
  letters and digits, compared lowercased; punctuation is ignored and a repeated query word counts
  once. A query with no words rejects with `empty query` (but on a closed notebook,
  `notebook is closed` comes first).
- Score: 3 per occurrence in the title plus 1 per occurrence in the body, summed over the query
  words. Results `{ id, title, score, excerpt }` are sorted by score (highest first), then id.
- `excerpt` is the body with whitespace collapsed; when longer than 60 characters it is cut to 60,
  trailing spaces trimmed, and `...` appended.
- `options.tag` restricts to notes with that tag; `options.limit` (default 10) must be a positive
  integer (`limit must be a positive integer`).

## Export and import

- `exportNotes(nb, format?)` exports every note in id order. `format` defaults to the notebook's
  `defaultFormat` (`json`). Unknown formats reject with `unknown format: <format>`.
- `json`: `{ "notebook": <name>, "notes": [{ id, title, body, tags }] }`, pretty-printed with 2
  spaces and a trailing newline.
- `csv`: header `id,title,tags,body`, tags joined by a space, fields quoted when they contain a
  comma, quote or newline (quotes doubled), `\n` line endings and a trailing newline.
- `markdown`: `# <name>` then, for each note, a blank line and `## <title>`, then (if it has tags)
  a blank line and `Tags: #a #b`, then (if it has a body) a blank line and the body. Example:
  `'# exp\n\n## One\n\nTags: #a #b\n\ntext\n\n## Two\n'`.
- `importNotes(nb, text, format)` adds notes from `json` (an object with a `notes` array of
  `{ title, body?, tags? }`) or `csv` (the export header; the id column is ignored, tags are split on
  whitespace) and resolves to the new ids. Errors: `cannot import markdown`,
  `CSV import needs the header id,title,tags,body`, `invalid JSON import`,
  `JSON import needs a "notes" array`, `unknown format: <format>`.
- Import is all-or-nothing: every item is validated before anything is added. The first bad item
  rejects with `import item <n>: <reason>` (n counts from 1, e.g.
  `import item 3: title is required`), and then no note, file, journal event or id is used.
- An export imports back to the same titles, bodies and tags.

## Backup and restore

- `backup(nb, destDir)` saves the catalog, creates `destDir/notes/` (with parents), copies
  `notebook.json`, `catalog.json`, `journal.log` (only if it exists; a notebook with no changes yet
  has none, and none is created) and every note file, writes `MANIFEST.json`
  `{ name, notes, ids }`, and resolves to `{ notes: <count> }`.
- `restore(nb, srcDir)` rejects with `not a backup: <srcDir>` when there is no `MANIFEST.json`.
  Otherwise it deletes the current note files, copies in the backup's notes, takes the backup's
  catalog (so ids continue from the backup's `nextId`), saves it, appends a `restore` journal event
  (id `null`) to the current journal and resolves to `{ notes: <count> }`. Afterwards `verify` finds
  nothing wrong and the restored state survives close and reopen.

## Reports and history

- `stats(nb)` resolves to `{ notes, tags, words, longest }`: tags is the number of distinct tags,
  words the total number of body words, longest `{ id, words }` for the note with the most body
  words (lowest id on ties) or `null` for an empty notebook.
- `verify(nb)` compares the catalog with `notes/` and resolves to a sorted list of problems:
  `missing file for note <id>`, `orphan file <name>.json` (files not ending in `.json` are ignored),
  `title mismatch for note <id>`.
- Every change appends one line `{ at, type, id }` to `journal.log`, with types `add`, `update`,
  `remove`, `tag`, `untag` (id = the note), `rename-tag` and `restore` (id `null`). `at` is the clock
  time when the event is written.
- `history(nb, options?)` resolves to the events, oldest first; `options.type` and `options.id`
  filter; `options.limit` (positive integer, else `limit must be a positive integer`) keeps the most
  recent n. A new notebook has no history.

## Constants

- `VERSION` is `'2.3.0'`; `FORMATS` is the frozen array `['json', 'csv', 'markdown']`;
  `slugify('Hello, World!')` is `'hello-world'` (lowercased words joined by `-`).
