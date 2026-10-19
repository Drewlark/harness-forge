cat > lru.mjs <<'JS'
export class LRUCache {
  #cap; #map = new Map();
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('capacity must be an integer >= 1');
    this.#cap = capacity;
  }
  get(key) {
    if (!this.#map.has(key)) return undefined;
    const v = this.#map.get(key); this.#map.delete(key); this.#map.set(key, v); return v;
  }
  put(key, value) {
    this.#map.delete(key); this.#map.set(key, value);
    if (this.#map.size > this.#cap) this.#map.delete(this.#map.keys().next().value);
  }
  has(key) { return this.#map.has(key); }
  delete(key) { return this.#map.delete(key); }
  get size() { return this.#map.size; }
  keys() { return [...this.#map.keys()]; }
}
JS
