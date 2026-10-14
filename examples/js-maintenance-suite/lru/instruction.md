Implement the `LRUCache` class in `lru.mjs`:

- `new LRUCache(capacity)`: `capacity` is an integer >= 1; otherwise throw a `RangeError`.
- `get(key)`: returns the value, or `undefined` if absent. A hit makes the key the most recently used.
- `put(key, value)`: inserts or updates the key and makes it the most recently used. If inserting a new key exceeds the capacity, evict the least recently used key first.
- `has(key)`: true if present. Does **not** change recency.
- `delete(key)`: removes the key; returns true if it was present.
- `size`: a getter for the number of entries.
- `keys()`: returns an array of keys from least to most recently used.

Keys can be any value (compare like `Map` does). `get`, `put`, `has` and `delete` must be O(1) on average. `bash check.sh` runs the existing tests.
