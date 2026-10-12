import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let wrap;
try {
  ({ wrap } = await import('./wrap.mjs'));
} catch (err) {
  console.log(`FAIL import wrap.mjs: ${err && err.message}`);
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
function eq(text, width, expected) {
  check(`wrap(${fmt(text)}, ${width})`, () => {
    let actual;
    try {
      actual = wrap(text, width);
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
function throwsT(text, width, ErrorType) {
  check(`wrap(${fmt(text)}, ${fmt(width)}) throws ${ErrorType.name}`, () => {
    let result;
    try {
      result = wrap(text, width);
    } catch (err) {
      if (!(err instanceof ErrorType)) throw new Error(`expected ${ErrorType.name}, got ${err && err.name}: ${err && err.message}`);
      return;
    }
    throw new Error(`expected ${ErrorType.name} to be thrown, got ${fmt(result)}`);
  });
}

eq('the quick brown fox', 10, 'the quick\nbrown fox');
eq('the quick brown fox', 9, 'the quick\nbrown fox');
eq('aaa bbb ccc', 7, 'aaa bbb\nccc');
eq('a b c d e f', 3, 'a b\nc d\ne f');
eq('Lorem ipsum dolor sit amet', 11, 'Lorem\nipsum dolor\nsit amet');
eq('pack my box with five dozen liquor jugs', 12, 'pack my box\nwith five\ndozen liquor\njugs');
eq('  hello \t\n  world  ', 20, 'hello world');
eq('one\ntwo three', 20, 'one two three');
eq('', 5, '');
eq('   \n\t ', 5, '');
eq('abcdefghij', 4, 'abcd\nefgh\nij');
eq('abcdefgh', 4, 'abcd\nefgh');
eq('abcd ef', 4, 'abcd\nef');
eq('a bcdefg', 4, 'a\nbcde\nfg');
eq('to be extraordinary ok', 6, 'to be\nextrao\nrdinar\ny ok');
eq('a bc', 1, 'a\nb\nc');
throwsT('abc', 0, RangeError);
throwsT('abc', 2.5, RangeError);
throwsT(null, 5, TypeError);

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
