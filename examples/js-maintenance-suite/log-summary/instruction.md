Write `summarize.mjs`, a Node script that reads `access.log` from the current directory and writes `report.json`.

Log format: a valid line has exactly five fields separated by single spaces:
`<timestamp> <method> <path> <status> <latency>`
- method is one of GET, POST, PUT, DELETE, PATCH
- path starts with `/` and may include a query string (`?…`)
- status is a three-digit number
- latency is a non-negative integer followed by `ms`, e.g. `123ms`

Blank lines are ignored. Any other non-blank line is malformed.

`report.json` must contain:
- `total`: number of valid lines
- `skipped`: number of malformed lines
- `byStatus`: object mapping each status code that occurs (as a string key) to its count
- `topPaths`: the 3 most frequent paths as `[{ "path": ..., "count": ... }]`, with the query string removed before counting. Order by count descending, then path ascending. Fewer than 3 entries if there are fewer distinct paths.
- `p95LatencyMs`: nearest-rank 95th percentile of latency: sort ascending and take the value at index `ceil(0.95 * total) - 1`. `null` when `total` is 0.

The script must work for any log in this format, not just the sample. `bash check.sh` runs it on the sample `access.log` and compares the result with `expected-report.json`.
