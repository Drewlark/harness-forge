import assert from 'node:assert/strict';
import { LRUCache } from '../lru.mjs';
const c = new LRUCache(2);
c.put('a', 1);
c.put('b', 2);
assert.equal(c.get('a'), 1);
c.put('c', 3); // evicts b
assert.equal(c.get('b'), undefined);
assert.deepEqual(c.keys(), ['a', 'c']);
