import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let merge, insert, subtract;
try {
  ({ merge, insert, subtract } = await import('./intervals.mjs'));
} catch (err) {
  console.log(`FAIL import intervals.mjs: ${err && err.message}`);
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
function throwsRange(label, thunk) {
  check(label, () => {
    let result;
    try {
      result = thunk();
    } catch (err) {
      if (!(err instanceof RangeError)) throw new Error(`expected RangeError, got ${err && err.name}: ${err && err.message}`);
      return;
    }
    throw new Error(`expected RangeError to be thrown, got ${fmt(result)}`);
  });
}
const deepFreeze = (list) => Object.freeze(list.map((iv) => Object.freeze([...iv])));

eq('merge example', () => merge([[5, 8], [1, 3], [2, 4]]), [[1, 4], [5, 8]]);
eq('merge touching', () => merge([[1, 3], [3, 5]]), [[1, 5]]);
eq('merge nested', () => merge([[1, 10], [2, 3], [4, 5]]), [[1, 10]]);
eq('merge duplicates', () => merge([[3, 4], [1, 2], [3, 4]]), [[1, 2], [3, 4]]);
eq('merge drops empty intervals', () => merge([[7, 7], [2, 2]]), []);
eq('merge empty list', () => merge([]), []);
eq('merge keeps gap of one', () => merge([[0, 2], [3, 5]]), [[0, 2], [3, 5]]);
eq('merge negative', () => merge([[-5, -2], [-3, 1]]), [[-5, 1]]);
check('merge does not mutate frozen input', () => {
  const input = deepFreeze([[4, 6], [1, 2], [2, 3]]);
  assert.deepStrictEqual(merge(input), [[1, 3], [4, 6]]);
});

eq('insert bridging', () => insert([[1, 2], [5, 6]], [2, 5]), [[1, 6]]);
eq('insert empty interval', () => insert([[1, 2]], [4, 4]), [[1, 2]]);
eq('insert into empty list', () => insert([], [3, 7]), [[3, 7]]);
eq('insert in gap', () => insert([[1, 2], [8, 9]], [4, 6]), [[1, 2], [4, 6], [8, 9]]);
eq('insert into unsorted input', () => insert([[10, 12], [0, 3]], [2, 5]), [[0, 5], [10, 12]]);

eq('subtract example', () => subtract([[0, 10]], [[2, 3], [5, 7]]), [[0, 2], [3, 5], [7, 10]]);
eq('subtract everything', () => subtract([[0, 5]], [[0, 5]]), []);
eq('subtract overlapping edges', () => subtract([[0, 10]], [[-5, 2], [8, 20]]), [[2, 8]]);
eq('subtract from overlapping a', () => subtract([[0, 4], [2, 6]], [[3, 4]]), [[0, 3], [4, 6]]);
eq('subtract from empty', () => subtract([], [[1, 2]]), []);
eq('subtract nothing', () => subtract([[5, 9], [1, 5]], []), [[1, 9]]);
eq('subtract empty interval', () => subtract([[0, 5], [5, 10]], [[5, 5]]), [[0, 10]]);
eq('subtract across several a', () => subtract([[0, 3], [5, 8], [10, 13]], [[2, 11]]), [[0, 2], [11, 13]]);

throwsRange('merge start > end', () => merge([[3, 1]]));
throwsRange('merge non-integer', () => merge([[0, 1.5]]));
throwsRange('insert bad new interval', () => insert([[0, 1]], [5]));

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
