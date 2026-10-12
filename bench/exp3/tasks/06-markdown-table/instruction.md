Implement `markdownTable(rows, options = {})` in `table.mjs`. `rows` is an array of plain objects; the function returns a Markdown table as a string, lines joined with `\n` and no trailing newline.

- **Layout.** The first line is the header (the column names), the second is the separator, then one line per row. Each line is `| ` + the cells joined with ` | ` + ` |`. For `[{ name: 'Anna', city: 'Rome' }]` the result is:

  ```
  | name | city |
  | ---- | ---- |
  | Anna | Rome |
  ```
- **Columns.** By default the columns are every key that appears in any row, in order of first appearance (scanning rows in order, then each row's keys in order). `options.columns`, an array of keys, replaces this: it sets the order and leaves out any other keys.
- **Cell text.** Values are converted with `String()` (`42` → `'42'`, `true` → `'true'`). A value that is `null` or `undefined`, or a key the row does not have, is an empty cell. Every `|` in a header or cell is written as `\|`.
- **Width.** A column's width is the length of its longest text (header or cell, after escaping), but at least 3. Every cell is padded with spaces to that width, and the separator cell is that many characters long. `[{ a: 'x', bb: 'long' }]` gives `| a   | bb   |`, `| --- | ---- |`, `| x   | long |`.
- **Alignment.** `options.align` maps a column name to `'left'`, `'right'` or `'center'`. Left: separator `:` followed by dashes (`:---`), text padded on the right. Right: dashes followed by `:` (`---:`), text padded on the left. Center: `:` dashes `:` (`:-:`), padding split evenly with any odd extra space on the right. A column with no alignment uses only dashes and pads on the right. Header cells are padded the same way as the cells below them.
- **Numbers.** A column with no entry in `options.align` whose values, ignoring empty cells, are all numbers (`typeof value === 'number'`) and include at least one number is right-aligned. A column mixing numbers and strings is not. `options.align` always wins.
- **Empty input.** With no rows, the result is `''` if `options.columns` is not given; otherwise it is just the header and separator lines for those columns.

Run `node test.mjs` to check your work.
