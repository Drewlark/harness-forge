`ratelimit.mjs` has bugs. Please make it follow this spec exactly.

`createRateLimiter({ limit, windowMs, now })` returns a sliding-window rate limiter. `now` is a function returning the current time in milliseconds (default `Date.now`); the limiter calls it on every operation instead of reading the clock itself.

- `limit` must be a positive integer and `windowMs` a positive number; otherwise `createRateLimiter` throws a `RangeError`. For example `limit: 0`, `limit: 2.5`, `windowMs: 0` and `windowMs: -5` all throw.
- `tryAcquire(key)` decides whether a request for `key` at the current time `t` is allowed. It is allowed when fewer than `limit` allowed requests for the same key were made in the window `(t - windowMs, t]`. A request made exactly `windowMs` ago no longer counts: with `limit: 1, windowMs: 1000`, requests at 0 and at 1000 are both allowed, but a second request at 999 would be denied.
- Allowed requests are recorded. Denied requests are not recorded and never count against later requests.
- `tryAcquire` returns `{ allowed, remaining, retryAfterMs }`.
  - When allowed: `remaining` is how many more requests for that key would be allowed right now, after counting this one, and `retryAfterMs` is `0`. With `limit: 3`, three requests in a row return `remaining` 2, 1, 0.
  - When denied: `remaining` is `0` and `retryAfterMs` is the time until the oldest counted request leaves the window. With `limit: 2, windowMs: 1000` and allowed requests at 100 and 400, a request at 700 returns `{ allowed: false, remaining: 0, retryAfterMs: 400 }`.
- Every key has its own independent limit. `reset(key)` forgets all requests for that key only; other keys are not affected.
- `prune()` removes every request that is outside the window from all keys, and stops tracking keys that have no requests left. `size()` returns the number of keys currently tracked. A key is tracked from its first allowed request until `prune()` or `reset()` removes it. Example with `limit: 5, windowMs: 1000`: a request for `'a'` at 0 and one for `'b'` at 600; at time 1000, `size()` is 2 before `prune()` and 1 after it.

Run `node test.mjs` to check your work.
