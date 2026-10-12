Implement the class `LRUCache` in `lru.mjs` (named export).

`new LRUCache({ max, ttlMs, now })`

- `max`: required positive integer, otherwise throw `RangeError`.
- `ttlMs`: optional positive number. If omitted, entries never expire.
- `now`: optional function returning the current time in milliseconds; defaults to `Date.now`. Always read the time through it.

An entry written by `set` at time `t` is **expired** once `now() >= t + ttlMs`. Expired entries behave exactly as if they were absent, everywhere.

Methods:

- `set(key, value)`: insert or overwrite. The entry becomes the most recently used and its TTL starts over. If there are then more than `max` live entries, evict least-recently-used live entries until there are `max`. Returns `this`.
- `get(key)`: the value of a live entry (and marks it most recently used), otherwise `undefined`. Does not restart the TTL.
- `has(key)`: `true` if a live entry exists. Does not change recency.
- `delete(key)`: removes the entry; returns `true` only if a live entry was removed.
- `size` (getter): the number of live entries.
- `keys()`: array of live keys ordered from least to most recently used. Does not change recency.

Keys use `Map` key equality (`NaN` equals `NaN`; objects compare by identity). Values may be anything, including `undefined`.

Run `node test.mjs` to check your work.
