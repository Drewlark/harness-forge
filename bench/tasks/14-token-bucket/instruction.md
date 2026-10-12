Implement the `RateLimiter` class in `ratelimiter.mjs` (a token bucket).

**`new RateLimiter({ capacity, refillPerSec, now })`**
- `capacity`: maximum number of tokens; a finite number `> 0` (may be fractional).
- `refillPerSec`: tokens added per second; a finite number `> 0`.
- `now`: optional function returning the current time in milliseconds; defaults to `Date.now`. Always read time through it.
- Invalid `capacity` or `refillPerSec` (missing, non-number, `NaN`, `Infinity`, `<= 0`) throws `RangeError`.
- The bucket starts **full** at the time of construction.

**Refill.** Tokens accrue continuously: after `ms` milliseconds the bucket gains `ms / 1000 * refillPerSec` tokens, but never holds more than `capacity`. Token counts are fractional (plain JS numbers). Every member below first brings the bucket up to date with the current time. If the clock ever goes backwards, add nothing and keep measuring from the latest time seen so far.

**Members**
- `available` (getter) → current token count (may be fractional).
- `tryRemove(n = 1)` → if at least `n` tokens are available, removes `n` and returns `true`; otherwise removes nothing and returns `false`.
- `timeUntil(n = 1)` → milliseconds from now until `tryRemove(n)` would succeed if nothing else removed tokens: `0` if it would succeed now, otherwise the exact wait rounded **up** to a whole millisecond (`Math.ceil`). Does not remove tokens.
- For both methods, `n` must be a finite number with `0 < n <= capacity`; otherwise throw `RangeError` (a request larger than the capacity can never succeed).

Run `node test.mjs` to check your work.
