Implement `mergeRecords(records)` in `merge.mjs`.

`records` is an array of objects. Each has an `id` (a string or a number), an `updatedAt` timestamp (a number) and any number of other fields. Records with the same `id` describe the same entity; `mergeRecords` returns a new array with one merged record per `id`. The input is not modified.

- A merged record has the `id`, `updatedAt` set to the largest `updatedAt` in its group, every other field that appears in any record of the group, and a `_from` object (see below). Example: `[{ id: 1, updatedAt: 5, name: 'Ann' }, { id: 1, updatedAt: 9, email: 'a@x.io' }]` merges to `[{ id: 1, updatedAt: 9, name: 'Ann', email: 'a@x.io', _from: { name: 0, email: 1 } }]`.
- When records disagree on a field, the value from the record with the newest `updatedAt` wins, regardless of where it is in the input. If two records have the same `updatedAt`, the one later in the input wins.
- `null` and `undefined` count as missing: they never overwrite a real value, even from a newer record. If a field is missing in every record of the group, the merged value is `null`.
- Array values are combined instead of overwritten: the result contains each distinct element (compared with `===`) once, in the order they are first seen when going through the records in input order. `['a', 'b']` in the first record and `['c', 'a']` in a later one give `['a', 'b', 'c']`, whatever their timestamps.
- `_from` records provenance. For each field other than `id` and `updatedAt`, `_from[field]` is the index, in the input `records` array, of the record the value came from. For an array field it is instead the array of indexes of every record that had an array in that field, ascending. A field whose merged value is `null` has no `_from` entry.
- Records whose `id` is `null` or `undefined` are skipped (their indexes still count for `_from`).
- The output is sorted by `id` ascending: numbers numerically (`2` before `10`), strings by plain `<` comparison. All ids in one call have the same type.

Run `node test.mjs` to check your work.
