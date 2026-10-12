import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let formatBytes, parseBytes;
try {
  ({ formatBytes, parseBytes } = await import('./bytes.mjs'));
} catch (err) {
  console.log(`FAIL import bytes.mjs: ${err && err.message}`);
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
function eq(label, thunk, expected) {
  check(label, () => {
    let actual;
    try {
      actual = thunk();
    } catch (err) {
      throw new Error(`expected ${fmt(expected)}, but threw ${err && err.name}: ${err && err.message}`);
    }
    try {
      assert.deepStrictEqual(actual, expected);
    } catch {
      throw new Error(`expected ${fmt(expected)}, got ${fmt(actual)}`);
    }
  });
}
function throwsT(label, thunk, ErrorType) {
  check(label, () => {
    let result;
    try {
      result = thunk();
    } catch (err) {
      if (!(err instanceof ErrorType)) throw new Error(`expected ${ErrorType.name}, got ${err && err.name}: ${err && err.message}`);
      return;
    }
    throw new Error(`expected ${ErrorType.name} to be thrown, got ${fmt(result)}`);
  });
}

const KiB = 1024;
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const TiB = 1024 ** 4;

const formatted = [
  [0, '0 B'],
  [1, '1 B'],
  [512, '512 B'],
  [1023, '1023 B'],
  [1024, '1.0 KiB'],
  [1536, '1.5 KiB'],
  [10 * KiB, '10.0 KiB'],
  [300 * KiB, '300.0 KiB'],
  [MiB, '1.0 MiB'],
  [1500000, '1.5 MiB'],
  [5 * MiB, '5.0 MiB'],
  [2.5 * MiB, '2.5 MiB'],
  [GiB, '1.0 GiB'],
  [3 * TiB, '3.0 TiB'],
  [2048 * TiB, '2048.0 TiB'],
];
for (const [n, s] of formatted) eq(`formatBytes(${n})`, () => formatBytes(n), s);

throwsT('formatBytes(-1)', () => formatBytes(-1), RangeError);
throwsT('formatBytes(1.5)', () => formatBytes(1.5), RangeError);
throwsT('formatBytes(NaN)', () => formatBytes(NaN), RangeError);
throwsT("formatBytes('1024')", () => formatBytes('1024'), RangeError);

const parsed = [
  ['0 B', 0],
  ['512 B', 512],
  ['1.5 KiB', 1536],
  ['0.5KiB', 512],
  ['2 MiB', 2 * MiB],
  ['1.0 GiB', GiB],
  ['3 TiB', 3 * TiB],
  ['1.25 KiB', 1280],
];
for (const [s, n] of parsed) eq(`parseBytes(${fmt(s)})`, () => parseBytes(s), n);

for (const bad of ['', 'MiB', '12', '12 kb', '1.5 MB', '1,5 KiB', '-1 KiB', '1.5 kib']) {
  throwsT(`parseBytes(${fmt(bad)})`, () => parseBytes(bad), SyntaxError);
}
throwsT('parseBytes(42)', () => parseBytes(42), SyntaxError);

check('parseBytes(formatBytes(n)) for exact multiples', () => {
  for (const n of [7, KiB, 3 * KiB, 64 * MiB, 9 * GiB]) {
    const s = formatBytes(n);
    const back = parseBytes(s);
    if (back !== n) throw new Error(`parseBytes(${fmt(s)}): expected ${n}, got ${fmt(back)}`);
  }
});

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
