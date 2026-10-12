`money.mjs` has bugs. Fix them so every function follows this spec. All amounts are integers in cents; never use floating-point to represent cents.

**`parse(str)`** → integer cents. Accepted form (after trimming surrounding whitespace): optional leading `-`, optional `$`, then dollars, then optionally `.` and 1–2 digits of cents. Dollars are either plain digits (`1234`) or correctly grouped with commas (`1,234,567`). Examples: `"19.99"` → `1999`, `"$1,234.5"` → `123450`, `"-$0.07"` → `-7`, `"5"` → `500`. Anything else (e.g. `"1,23"`, `"$-1"`, `"1.234"`) throws an `Error`. A non-string throws `TypeError`.

**`format(cents)`** → string like `"$1,234,567.89"`: `$`, dollars with a comma every three digits from the right, `.`, exactly two cent digits. Negative amounts put the minus sign first: `-105` → `"-$1.05"`, `-5` → `"-$0.05"`. Zero is `"$0.00"`. A non-integer throws `TypeError`.

**`allocate(total, ratios)`** → array of integer cents, one per ratio, summing exactly to `total`, using the largest remainder method:
1. Each part starts as `floor(total * ratio / sum(ratios))`.
2. The leftover cents are handed out one each to the parts with the largest fractional remainders. Ties go to the earlier index.

Example: `allocate(10, [1, 2])` → `[3, 7]`; `allocate(100, [1, 1, 1])` → `[34, 33, 33]`.
Throw `RangeError` if `total` is not a non-negative integer, `ratios` is empty or not an array, any ratio is not a non-negative integer, or all ratios are zero.

Run `node test.mjs` to check your work.
