import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 5 });
let total = 0;
let failed = 0;

function check(name, fn) {
  total++;
  try {
    fn();
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n  ${String(err && err.message).split('\n')[0]}`);
  }
}

function eq(name, thunk, expected) {
  check(name, () => {
    let actual;
    try {
      actual = thunk();
    } catch (e) {
      throw new Error(`expected ${fmt(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.deepStrictEqual(actual, expected, `expected ${fmt(expected)}, got ${fmt(actual)}`);
  });
}

function throws(name, thunk, ErrorType) {
  check(name, () => {
    let actual;
    try {
      actual = thunk();
    } catch (e) {
      assert.ok(e instanceof ErrorType, `expected ${ErrorType.name}, but threw ${e && e.name}: ${e && e.message}`);
      return;
    }
    assert.fail(`expected ${ErrorType.name} to be thrown, got ${fmt(actual)}`);
  });
}

let parse, format, allocate;
try {
  ({ parse, format, allocate } = await import('./money.mjs'));
} catch (err) {
  console.log(`FAIL import money.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

for (const [input, cents] of [
  ['19.99', 1999],
  ['$1,234.5', 123450],
  ['-$0.07', -7],
  ['5', 500],
  ['  $12.30 ', 1230],
  ['1234567.01', 123456701],
  ['0.57', 57],
]) {
  eq(`parse(${JSON.stringify(input)})`, () => parse(input), cents);
}
throws('parse("1,23")', () => parse('1,23'), Error);
throws('parse("$-1")', () => parse('$-1'), Error);
throws('parse("1.234")', () => parse('1.234'), Error);
throws('parse(12)', () => parse(12), TypeError);

for (const [cents, text] of [
  [0, '$0.00'],
  [7, '$0.07'],
  [1999, '$19.99'],
  [-105, '-$1.05'],
  [-5, '-$0.05'],
  [123456, '$1,234.56'],
  [123456789, '$1,234,567.89'],
  [100000, '$1,000.00'],
]) {
  eq(`format(${cents})`, () => format(cents), text);
}
throws('format(1.5)', () => format(1.5), TypeError);

eq('allocate(10, [1, 2])', () => allocate(10, [1, 2]), [3, 7]);
eq('allocate(100, [1, 1, 1])', () => allocate(100, [1, 1, 1]), [34, 33, 33]);
eq('allocate(7, [1, 1, 1, 1])', () => allocate(7, [1, 1, 1, 1]), [2, 2, 2, 1]);
eq('allocate(100, [0, 1, 1])', () => allocate(100, [0, 1, 1]), [0, 50, 50]);
eq('allocate(2, [4, 1, 1])', () => allocate(2, [4, 1, 1]), [2, 0, 0]);
eq('allocate(0, [3, 5])', () => allocate(0, [3, 5]), [0, 0]);
throws('allocate(10, [0, 0])', () => allocate(10, [0, 0]), RangeError);
throws('allocate(-1, [1])', () => allocate(-1, [1]), RangeError);
throws('allocate(10, [])', () => allocate(10, []), RangeError);

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
