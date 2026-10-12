export class LRUCache {
  #map = new Map(); // key -> { value, at }, ordered least -> most recently used
  #max;
  #ttl;
  #now;

  constructor({ max, ttlMs, now } = {}) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
    if (ttlMs !== undefined && !(typeof ttlMs === 'number' && ttlMs > 0)) throw new RangeError('ttlMs must be a positive number');
    this.#max = max;
    this.#ttl = ttlMs;
    this.#now = now ?? Date.now;
  }

  #purge() {
    if (this.#ttl === undefined) return;
    const t = this.#now();
    for (const [k, e] of this.#map) if (t >= e.at + this.#ttl) this.#map.delete(k);
  }

  set(key, value) {
    const at = this.#now();
    this.#purge();
    this.#map.delete(key);
    this.#map.set(key, { value, at });
    while (this.#map.size > this.#max) this.#map.delete(this.#map.keys().next().value);
    return this;
  }

  get(key) {
    this.#purge();
    const e = this.#map.get(key);
    if (!e) return undefined;
    this.#map.delete(key);
    this.#map.set(key, e);
    return e.value;
  }

  has(key) {
    this.#purge();
    return this.#map.has(key);
  }

  delete(key) {
    this.#purge();
    return this.#map.delete(key);
  }

  get size() {
    this.#purge();
    return this.#map.size;
  }

  keys() {
    this.#purge();
    return [...this.#map.keys()];
  }
}
