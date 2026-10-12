# Plan

Small changes to the inventory report. Each one is independent; tick it (`- [x]`) when it is done.

- [ ] **1. Thousands separators.** `formatCents` groups the dollars in threes with commas: `formatCents(123456789)` is `$1,234,567.89`, `formatCents(-100000)` is `-$1,000.00`, `formatCents(99999)` is `$999.99`.
- [ ] **2. Low-stock boundary.** An item is low on stock when `qty <= reorder` (today it is only `qty < reorder`), except that an item whose `reorder` is 0 is never low on stock. This applies to `lowStock` and so to the report.
- [ ] **3. Row validation.** `parseInventory` throws an `Error` whose message contains `line N` when a row has a bad value, where N is the row's 1-based line number in the input text (the header is line 1, and blank lines are counted). A value is bad when: `qty` is not made only of digits (so `-3`, `2.5`, `x` and an empty cell are bad); `price` is not digits optionally followed by a `.` and one or two digits (so `abc`, `1.234`, `-2` and an empty cell are bad); or `reorder` is present and non-empty but not made only of digits.
- [ ] **4. Duplicate SKUs.** `parseInventory` throws an `Error` whose message contains `duplicate sku: <sku>` (for example `duplicate sku: H1`) when a SKU appears on more than one row.
- [ ] **5. Category filter.** `renderReport(items, { category })` reports only the items of that category: only its category line, and only its items in the low-stock section (and in the total line of item 7). Without the option, every category is reported.
- [ ] **6. Categories by value.** `renderReport` lists the category lines by total value, highest first; categories with the same value are ordered by name (ascending, plain string comparison). `totalsByCategory` itself is unchanged.
- [ ] **7. Total line.** Right after the category lines and before `LOW STOCK`, `renderReport` adds a line `TOTAL: <skus> skus, <units> units, <value>` summing all reported items, with the value formatted by `formatCents`. For example `TOTAL: 3 skus, 15 units, $142.50`.
- [ ] **8. Empty low-stock section.** When no reported item is low on stock, the `LOW STOCK` line is followed by a single line `- none` (which is then the last line of the report).
