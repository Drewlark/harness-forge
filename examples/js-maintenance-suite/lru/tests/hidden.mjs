import assert from 'node:assert/strict';
const { LRUCache } = await import(process.env.WORKSPACE + '/lru.mjs');
for (const bad of [0, -1, 1.5, NaN, '2']) assert.throws(() => new LRUCache(bad), RangeError, String(bad));
const c = new LRUCache(3);
c.put('a', 1); c.put('b', 2); c.put('c', 3);
assert.equal(c.size, 3);
assert.equal(c.has('a'), true);       // has() must not refresh 'a'
c.put('d', 4);                         // evicts a
assert.deepEqual(c.keys(), ['b', 'c', 'd']);
c.put('b', 20);                        // update refreshes b
assert.deepEqual(c.keys(), ['c', 'd', 'b']);
assert.equal(c.get('b'), 20);
assert.equal(c.size, 3);
c.get('c');
assert.deepEqual(c.keys(), ['d', 'b', 'c']);
assert.equal(c.delete('d'), true);
assert.equal(c.delete('d'), false);
assert.equal(c.size, 2);
c.put('e', 5);                         // fits, no eviction
assert.deepEqual(c.keys(), ['b', 'c', 'e']);
const o = {}; const one = new LRUCache(1);
one.put(o, 'obj'); assert.equal(one.get(o), 'obj'); assert.equal(one.get({}), undefined);
one.put(1, 'num'); assert.equal(one.has(o), false); assert.equal(one.get('1'), undefined);
one.put(NaN, 'nan'); assert.equal(one.get(NaN), 'nan');
assert.equal(c.get('zzz'), undefined);
assert.deepEqual(c.keys(), ['b', 'c', 'e'], 'a miss must not change order');
const big = new LRUCache(50000); const t = Date.now();
for (let i = 0; i < 200000; i++) { big.put(i, i); big.get(i - 1000); }
assert.ok(Date.now() - t < 3000, 'operations must be O(1)');
assert.equal(big.size, 50000);
console.log('hidden ok');
