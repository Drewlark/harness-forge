import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let toRoman, fromRoman;
try {
  ({ toRoman, fromRoman } = await import('./roman.mjs'));
} catch (err) {
  console.log(`FAIL import roman.mjs: ${err && err.message}`);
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

const to = [
  [1, 'I'],
  [3, 'III'],
  [4, 'IV'],
  [9, 'IX'],
  [14, 'XIV'],
  [40, 'XL'],
  [49, 'XLIX'],
  [90, 'XC'],
  [99, 'XCIX'],
  [400, 'CD'],
  [444, 'CDXLIV'],
  [999, 'CMXCIX'],
  [1666, 'MDCLXVI'],
  [1990, 'MCMXC'],
  [1994, 'MCMXCIV'],
  [1999, 'MIM'],
  [2024, 'MMXXIV'],
  [3888, 'MMMDCCCLXXXVIII'],
  [3999, 'MMMCMXCIX'],
];
for (const [n, s] of to) eq(`toRoman(${n})`, () => toRoman(n), s);

throwsT('toRoman(0)', () => toRoman(0), RangeError);
throwsT('toRoman(4000)', () => toRoman(4000), RangeError);
throwsT('toRoman(2.5)', () => toRoman(2.5), RangeError);

eq("fromRoman('MMXXIV')", () => fromRoman('MMXXIV'), 2024);
eq("fromRoman('XLII')", () => fromRoman('XLII'), 42);
eq("fromRoman('CDXLIV')", () => fromRoman('CDXLIV'), 444);
eq("fromRoman('MMMCMXCIX')", () => fromRoman('MMMCMXCIX'), 3999);
for (const bad of ['IIII', 'iv', '', 'IC', 'VX', 'MMMM', 'XIIV']) {
  throwsT(`fromRoman(${fmt(bad)})`, () => fromRoman(bad), SyntaxError);
}

check('round trip 1..3999', () => {
  for (let n = 1; n <= 3999; n++) {
    const s = toRoman(n);
    const back = fromRoman(s);
    if (back !== n) throw new Error(`fromRoman(toRoman(${n})) = fromRoman(${fmt(s)}): expected ${n}, got ${fmt(back)}`);
  }
});

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
