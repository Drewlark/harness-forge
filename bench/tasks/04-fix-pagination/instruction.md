`paginate.mjs` implements pagination helpers, but it has several bugs. Fix the module so it follows this spec exactly. Keep the exported names and signatures.

**`pageCount(total, pageSize)`**: the number of pages needed for `total` items: `0` when `total` is 0, otherwise `ceil(total / pageSize)`.

**`paginate(items, page, pageSize)`**: pages are 1-based. Returns `{ items, page, pageSize, total, totalPages, hasPrev, hasNext }`, where `items` is the slice of the input for the returned (clamped) `page`, `total` is the input length, and `totalPages` is `pageCount(total, pageSize)`.

- `page` is clamped: anything below 1 (including 0 and negative numbers) becomes 1; anything above `totalPages` becomes `totalPages`. With no items, `page` is 1 and `items` is `[]`.
- `hasPrev` is `page > 1`; `hasNext` is `page < totalPages`.
- The input array must not be mutated.

**`formatRange(page, pageSize, total)`**: a label for the clamped page (same clamping as `paginate`) using 1-based item numbers, `"<first>-<last> of <total>"`, e.g. `"11-20 of 45"`. The last page ends at the real last item (`"41-45 of 45"`). A page holding exactly one item shows just that number (`"7 of 7"`). When `total` is 0 the result is `"0 of 0"`.

**Errors** (all three functions): a `pageSize` that is not a positive integer throws `RangeError`; in `paginate` and `formatRange`, a `page` that is not an integer throws `TypeError`.

Run `node test.mjs` to check your work.
