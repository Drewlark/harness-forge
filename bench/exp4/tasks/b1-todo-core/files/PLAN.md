# Plan

Small changes to the todo core. Each one is independent; tick it (`- [x]`) when it is done.

- [ ] **1. Tags are case-insensitive.** `parseLine` lowercases tags and drops repeated tags, keeping the order in which they first appear: `parseLine('x #Home #home #Work').tags` is `['home', 'work']`. `list({ tag })` also matches case-insensitively: `list({ tag: 'HOME' })` returns the items tagged `#home`.
- [ ] **2. Priority validation.** In `parseLine`, a word made of `!` followed by one or more digits is a priority. If its number is not 1, 2 or 3 (for example `!0`, `!4` or `!12`), `parseLine` throws a `RangeError`.
- [ ] **3. Due date validation.** A `due:` value must have the shape `YYYY-MM-DD` (four digits, a dash, two digits, a dash, two digits; only the shape is checked). Otherwise `parseLine` throws an `Error` whose message contains `invalid due date`.
- [ ] **4. No empty titles.** `TodoList.add` throws an `Error` whose message contains `empty title` when the line has no title words (for example `'#home !1'` or `'   '`). The failed add adds nothing and does not use up an id: the next successful add gets the id it would have got otherwise.
- [ ] **5. Removing an unknown item.** `remove(id)` throws an `Error` with the message `no such item: <id>` (the same message `complete` uses) when there is no item with that id, and removes nothing.
- [ ] **6. Filter by done state.** `list({ done: true })` returns only completed items and `list({ done: false })` only open ones. `done` and `tag` can be combined (an item must match both). Without `done`, items are not filtered by state.
- [ ] **7. Sorting.** `list({ sort: 'priority' })` returns the items by priority (1 first), ties by id ascending. `list({ sort: 'due' })` returns them by due date ascending, items without a due date last, ties by id ascending. Filters apply before sorting. Without `sort`, items stay in insertion order, and a sorted call never changes the order that later unsorted `list()` calls return.
- [ ] **8. Summary line.** `formatList(items)` ends with a summary line `<n> items, <d> done`, where `d` is the number of completed items (`1 item, 0 done` when there is exactly one item). An empty list formats as just `0 items, 0 done`.
