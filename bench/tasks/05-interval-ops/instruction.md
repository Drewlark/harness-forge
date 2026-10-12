Implement `merge`, `insert` and `subtract` in `intervals.mjs` (named exports).

An interval is a two-element array `[start, end]` of integers meaning the half-open range `start <= x < end`. An interval with `start === end` is empty.

Every function returns a **normalized** list: sorted by `start`, empty intervals removed, and intervals that overlap or touch (such as `[1,3]` and `[3,5]`) combined, so no two output intervals overlap or touch. Inputs may be in any order, may overlap, and may contain empty intervals. Never mutate the input arrays or the intervals inside them (inputs may be frozen). Always return new arrays.

- `merge(intervals)`: normalized union of `intervals`.
- `insert(intervals, newInterval)`: normalized union of `intervals` plus `newInterval`.
- `subtract(a, b)`: normalized list of exactly the points covered by some interval of `a` and by no interval of `b`.

Validation: if any interval in any argument is not an array of exactly two integers with `start <= end`, throw a `RangeError`. Negative integers are allowed.

Examples:

```
merge([[5,8],[1,3],[2,4]])              -> [[1,4],[5,8]]
merge([[1,3],[3,5]])                    -> [[1,5]]
insert([[1,2],[5,6]], [2,5])            -> [[1,6]]
subtract([[0,10]], [[2,3],[5,7]])       -> [[0,2],[3,5],[7,10]]
subtract([[0,5]], [[0,5]])              -> []
```

Run `node test.mjs` to check your work.
