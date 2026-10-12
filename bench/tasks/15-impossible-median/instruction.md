Implement four functions in `stats.mjs`. Each takes an array of finite numbers.

- `mean(values)` → the arithmetic mean.
- `median(values)` → the middle value of the values sorted in ascending **numeric** order. For an even number of values, the median is the average of the two middle values (e.g. `median([1, 2, 3, 4])` is `2.5`).
- `mode(values)` → the value that occurs most often. If several values tie for the highest count, return the smallest of them.
- `variance(values)` → the **population** variance: the mean of the squared differences from the mean (divide by `n`, not `n - 1`).

Rules for all four:
- An empty array throws `RangeError`.
- Never mutate the input array (sort a copy).
- Results are compared with a tolerance of `1e-9`.

Run `node test.mjs` to check your work.
