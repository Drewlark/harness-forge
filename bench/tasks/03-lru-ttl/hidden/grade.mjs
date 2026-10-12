import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const deepEqual = assert.deepStrictEqual;
const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
// Captured before the workspace module is imported, so it cannot tamper with them.
const realExit = process.exit.bind(process);
const realLog = console.log.bind(console);
const fail = (msg) => {
  realLog(`FAIL: ${msg}`);
  realExit(1);
};

if (process.argv[2] !== '--hidden') {
  const t = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), encoding: 'utf8', timeout: 2000 });
  if (t.status !== 0 || !/^ok$/m.test(t.stdout || '')) fail(t.error ? 'visible test.mjs timed out' : 'visible test.mjs does not pass');
  const token = randomUUID();
  const h = spawnSync(process.execPath, [SELF, '--hidden', token], { cwd: process.cwd(), encoding: 'utf8', timeout: 2000 });
  if (h.status !== 0 || !(h.stdout || '').includes(`HIDDEN-OK ${token}`)) {
    const last = (h.stdout || '').trim().split('\n').filter(Boolean).pop();
    fail(h.error ? 'hidden cases timed out' : last && last.startsWith('FAIL: ') ? last.slice(6) : `hidden cases did not complete (exit ${h.status}): ${(h.stderr || '').trim().split('\n')[0] || last || ''}`);
  }
  console.log('PASS');
  process.exit(0);
}

let LRUCache;
try {
  ({ LRUCache } = await import(pathToFileURL(join(process.cwd(), 'lru.mjs')).href));
} catch (err) {
  fail(`could not import lru.mjs: ${err && err.message}`);
}

function scenario(name, fn) {
  try {
    fn();
  } catch (err) {
    fail(`${name}: ${err && err.message}`);
  }
}
function expect(what, actual, expected) {
  try {
    deepEqual(actual, expected);
  } catch {
    throw new Error(`${what}: expected ${fmt(expected)}, got ${fmt(actual)}`);
  }
}
function clock() {
  const c = { t: 0, now: () => c.t };
  return c;
}

scenario('mixed gets then eviction (max 3)', () => {
  const c = new LRUCache({ max: 3 });
  c.set('x', 1).set('y', 2).set('z', 3);
  c.get('x');
  c.get('y');
  c.set('w', 4);
  expect('keys', c.keys(), ['x', 'y', 'w']);
  expect('has z', c.has('z'), false);
});

scenario('keys() does not change recency', () => {
  const c = new LRUCache({ max: 2 });
  c.set('a', 1).set('b', 2);
  c.keys();
  c.set('c', 3);
  expect('keys', c.keys(), ['b', 'c']);
});

scenario('expired LRU entry with max 1', () => {
  const k = clock();
  const c = new LRUCache({ max: 1, ttlMs: 50, now: k.now });
  c.set('p', 1);
  k.t = 50;
  c.set('q', 2);
  expect('keys', c.keys(), ['q']);
  expect('size', c.size, 1);
  expect('delete p', c.delete('p'), false);
});

scenario('expiry boundary with nonzero start', () => {
  const k = clock();
  const c = new LRUCache({ max: 3, ttlMs: 30, now: k.now });
  k.t = 10;
  c.set('k', 'v');
  k.t = 39;
  expect('has at 39', c.has('k'), true);
  k.t = 40;
  expect('has at 40', c.has('k'), false);
  expect('get at 40', c.get('k'), undefined);
});

scenario('re-set after expiry is a fresh entry', () => {
  const k = clock();
  const c = new LRUCache({ max: 2, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 1;
  c.set('b', 2);
  k.t = 150;
  c.set('a', 3);
  expect('keys', c.keys(), ['a']);
  expect('size', c.size, 1);
  expect('get a', c.get('a'), 3);
});

scenario('expired most-recently-used entry does not protect the LRU live one', () => {
  const k = clock();
  const c = new LRUCache({ max: 3, ttlMs: 100, now: k.now });
  c.set('a', 1);
  k.t = 40;
  c.set('b', 2);
  c.set('c', 3);
  k.t = 60;
  c.get('a');
  k.t = 100;
  c.set('d', 4);
  c.set('e', 5);
  expect('keys', c.keys(), ['c', 'd', 'e']);
  expect('has b', c.has('b'), false);
});

scenario('object keys by identity; undefined value counts', () => {
  const c = new LRUCache({ max: 2 });
  const k1 = [1];
  const k2 = [1];
  c.set(k1, undefined);
  c.set(k2, 'two');
  expect('has k1', c.has(k1), true);
  expect('get k2', c.get(k2), 'two');
  expect('size', c.size, 2);
  c.set(NaN, 'n');
  expect('keys', c.keys(), [k2, NaN]);
});

scenario('constructor rejects negative and fractional max', () => {
  for (const max of [-1, 2.5]) {
    let threw = null;
    try {
      new LRUCache({ max });
    } catch (err) {
      threw = err;
    }
    if (!(threw instanceof RangeError)) throw new Error(`max ${max}: expected RangeError`);
  }
});
realLog(`HIDDEN-OK ${process.argv[3]}`);
