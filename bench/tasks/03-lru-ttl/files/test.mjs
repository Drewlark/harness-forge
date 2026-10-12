import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let LRUCache;
try {
  ({ LRUCache } = await import('./lru.mjs'));
} catch (err) {
  console.log(`FAIL import lru.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

function check(name, fn) {
  total++;
  try {
    fn();
    passed++;
  } catch (err) {
    console.log(`FAIL ${name}\n  ${err && err.message}`);
  }
}
function expect(what, actual, expected) {
  try {
    assert.deepStrictEqual(actual, expected);
  } catch {
    throw new Error(`${what}: expected ${fmt(expected)}, got ${fmt(actual)}`);
  }
}
function clock(start = 0) {
  const c = { t: start, now: () => c.t };
  return c;
}

check('basic set/get', () => {
  const c = new LRUCache({ max: 3 });
  c.set('a', 1).set('b', 2);
  expect('get a', c.get('a'), 1);
  expect('get b', c.get('b'), 2);
  expect('get missing', c.get('zzz'), undefined);
  expect('size', c.size, 2);
});

check('evicts least recently used', () => {
  const c = new LRUCache({ max: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.set('c', 3);
  expect('keys', c.keys(), ['b', 'c']);
  expect('has a', c.has('a'), false);
  expect('size', c.size, 2);
});

check('get refreshes recency', () => {
  const c = new LRUCache({ max: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.get('a');
  c.set('c', 3);
  expect('keys', c.keys(), ['a', 'c']);
  expect('has b', c.has('b'), false);
});

check('has does not refresh recency', () => {
  const c = new LRUCache({ max: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.has('a');
  c.set('c', 3);
  expect('keys', c.keys(), ['b', 'c']);
});

check('overwrite updates value and recency', () => {
  const c = new LRUCache({ max: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.set('a', 'A2');
  c.set('c', 3);
  expect('keys', c.keys(), ['a', 'c']);
  expect('get a', c.get('a'), 'A2');
  expect('size', c.size, 2);
});

check('ttl expiry boundary', () => {
  const k = clock();
  const c = new LRUCache({ max: 5, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 99;
  expect('get at 99', c.get('a'), 1);
  k.t = 100;
  expect('get at 100', c.get('a'), undefined);
  expect('has at 100', c.has('a'), false);
});

check('get does not restart ttl', () => {
  const k = clock();
  const c = new LRUCache({ max: 5, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 50;
  expect('get at 50', c.get('a'), 1);
  k.t = 100;
  expect('has at 100', c.has('a'), false);
});

check('set restarts ttl', () => {
  const k = clock();
  const c = new LRUCache({ max: 5, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 60;
  c.set('a', 2);
  k.t = 120;
  expect('get at 120', c.get('a'), 2);
  k.t = 160;
  expect('get at 160', c.get('a'), undefined);
});

check('size and keys exclude expired entries', () => {
  const k = clock();
  const c = new LRUCache({ max: 5, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 50;
  c.set('b', 2);
  k.t = 100;
  expect('size', c.size, 1);
  expect('keys', c.keys(), ['b']);
});

check('expired entries never cause a live entry to be evicted', () => {
  const k = clock();
  const c = new LRUCache({ max: 2, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 10;
  c.set('b', 2);
  k.t = 20;
  c.get('a');
  k.t = 105;
  c.set('c', 3);
  expect('has b', c.has('b'), true);
  expect('keys', c.keys(), ['b', 'c']);
  expect('size', c.size, 2);
});

check('delete', () => {
  const k = clock();
  const c = new LRUCache({ max: 5, ttlMs: 100, now: k.now });
  c.set('a', 1);
  c.set('b', 2);
  expect('delete a', c.delete('a'), true);
  expect('delete a again', c.delete('a'), false);
  expect('keys', c.keys(), ['b']);
  k.t = 200;
  expect('delete expired b', c.delete('b'), false);
});

check('no ttl means no expiry', () => {
  const k = clock();
  const c = new LRUCache({ max: 2, now: k.now });
  c.set('a', 1);
  k.t = 1e12;
  expect('get a', c.get('a'), 1);
});

check('default clock works', () => {
  const c = new LRUCache({ max: 2, ttlMs: 60_000 });
  c.set('x', 42);
  expect('get x', c.get('x'), 42);
});

check('NaN, object keys and undefined values', () => {
  const c = new LRUCache({ max: 5 });
  const o1 = { id: 1 };
  c.set(NaN, 'nan');
  c.set(o1, 'obj');
  c.set('u', undefined);
  expect('get NaN', c.get(NaN), 'nan');
  expect('get o1', c.get(o1), 'obj');
  expect('get other object', c.get({ id: 1 }), undefined);
  expect('has u', c.has('u'), true);
  expect('size', c.size, 3);
});

check('constructor validates max', () => {
  for (const opts of [{ max: 0 }, { max: 1.5 }, {}]) {
    let threw = null;
    try {
      new LRUCache(opts);
    } catch (err) {
      threw = err;
    }
    if (!(threw instanceof RangeError)) throw new Error(`new LRUCache(${fmt(opts)}): expected RangeError, got ${threw ? threw.name : 'no error'}`);
  }
});

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
