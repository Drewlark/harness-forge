`retry.mjs` has bugs. Please make `retry(fn, options)` follow this spec exactly.

`retry(fn, options)` is an async function that calls `fn` until it succeeds or the attempts run out, waiting between attempts. Options:

| option | default | meaning |
| --- | --- | --- |
| `attempts` | `3` | maximum number of calls to `fn`, in total |
| `baseDelay` | `100` | wait in ms after the first failed attempt |
| `factor` | `2` | multiplier applied to the wait after each further failure |
| `maxDelay` | `10000` | upper limit for any single wait |
| `retryIf` | retry every error | `(error, attempt) => boolean` |
| `onAttempt` | none | `({ attempt, error, delay }) => void` |
| `sleep` | a `setTimeout` promise | `(ms) => Promise`, awaited to wait |

Rules:

- `fn(attempt)` is called with the attempt number, starting at `1`, and may return a value or a promise. `retry` resolves with the first successful result: if `fn` fails twice and then returns `'ok'`, `retry` resolves to `'ok'` after 3 calls.
- `fn` is called at most `attempts` times. With `attempts: 1` there is exactly one call and no retry.
- The wait after failed attempt `n` is `baseDelay * factor ** (n - 1)`, capped at `maxDelay`. With the defaults the waits are `100, 200, 400, ...`; with `baseDelay: 100, factor: 3, maxDelay: 500` they are `100, 300, 500, 500`.
- Waiting is done only by awaiting `sleep(ms)`. There is no wait before the first attempt and no wait after the last failed attempt: 4 failing attempts give exactly 3 calls to `sleep`.
- If `retryIf(error, attempt)` returns `false`, `retry` rejects with that error immediately, without sleeping and without calling `fn` again.
- When every attempt fails, `retry` rejects with the error thrown by the last attempt, the same object, not wrapped and not the first error.
- `onAttempt({ attempt, error, delay })` is called exactly once after every failed attempt, before any sleep. `delay` is the wait that follows, or `null` if no retry will follow (the attempt was the last one, or `retryIf` returned `false`). Example with `attempts: 2`: `{ attempt: 1, error, delay: 100 }` then `{ attempt: 2, error, delay: null }`.

Run `node test.mjs` to check your work.
