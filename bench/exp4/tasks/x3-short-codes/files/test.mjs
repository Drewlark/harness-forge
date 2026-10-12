import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let hash16, shortCode, bucket;
try {
  ({ hash16, shortCode, bucket } = await import('./codes.mjs'));
} catch (err) {
  console.log(`FAIL import codes.mjs: ${err && err.message}`);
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

const samples = ['', 'a', 'b', 'ab', 'ba', 'hello', 'Hello', 'héllo', '🙂', 'x'.repeat(5000), 'invoice-17', 'team:blue'];

check('hash16 returns an integer in 0..65535', () => {
  for (const s of samples) {
    const h = hash16(s);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 65535, `hash16(${fmt(s.slice(0, 20))}) = ${fmt(h)}`);
  }
});
check('hash16 is deterministic', () => {
  for (const s of samples) assert.equal(hash16(s), hash16(s), `hash16(${fmt(s.slice(0, 20))}) changed between calls`);
});
check('hash16 separates small inputs', () => {
  const pairs = [['a', 'b'], ['ab', 'ba'], ['hello', 'Hello'], ['hello', 'héllo'], ['', ' ']];
  for (const [x, y] of pairs) assert.notEqual(hash16(x), hash16(y), `hash16(${fmt(x)}) === hash16(${fmt(y)})`);
});
check('hash16 rejects non-strings', () => {
  for (const bad of [42, null, undefined, ['a'], { s: 'a' }]) assert.throws(() => hash16(bad), TypeError, `hash16(${fmt(bad)})`);
});

check('shortCode is 4 lowercase hex digits matching hash16', () => {
  for (const s of samples) {
    const code = shortCode(s);
    assert.match(code, /^[0-9a-f]{4}$/, `shortCode(${fmt(s.slice(0, 20))}) = ${fmt(code)}`);
    assert.equal(parseInt(code, 16), hash16(s), `shortCode(${fmt(s.slice(0, 20))}) = ${fmt(code)} but hash16 is ${hash16(s)}`);
  }
});

check('bucket is hash16 % n', () => {
  for (const s of samples) {
    for (const n of [1, 2, 7, 64, 1000]) assert.equal(bucket(s, n), hash16(s) % n, `bucket(${fmt(s.slice(0, 20))}, ${n})`);
  }
});
check('bucket rejects bad n', () => {
  for (const bad of [0, -3, 2.5, NaN, '4']) assert.throws(() => bucket('a', bad), RangeError, `bucket('a', ${fmt(bad)})`);
});

// The guarantee the invites table relies on: a code never belongs to two invites.
check('no two invite ids share a code (70,000 invites)', () => {
  const seen = new Map();
  for (let i = 0; i < 70000; i++) {
    const id = `invite-${i}`;
    const h = hash16(id);
    if (seen.has(h)) throw new Error(`${id} and ${seen.get(h)} both hash to ${h}`);
    seen.set(h, id);
  }
});

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
