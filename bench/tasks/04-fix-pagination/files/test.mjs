import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let pageCount, paginate, formatRange;
try {
  ({ pageCount, paginate, formatRange } = await import('./paginate.mjs'));
} catch (err) {
  console.log(`FAIL import paginate.mjs: ${err && err.message}`);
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

const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
const page = (items, totalItems, size, pageNo, totalPages, hasPrev, hasNext) => ({
  items,
  page: pageNo,
  pageSize: size,
  total: totalItems,
  totalPages,
  hasPrev,
  hasNext,
});

eq('pageCount(45, 10)', () => pageCount(45, 10), 5);
eq('pageCount(40, 10)', () => pageCount(40, 10), 4);
eq('pageCount(0, 10)', () => pageCount(0, 10), 0);
eq('pageCount(1, 10)', () => pageCount(1, 10), 1);
throwsT('pageCount(10, 0)', () => pageCount(10, 0), RangeError);

eq('paginate 45 items, page 1', () => paginate(range(45), 1, 10), page(range(10), 45, 10, 1, 5, false, true));
eq('paginate 45 items, page 3', () => paginate(range(45), 3, 10), page([21, 22, 23, 24, 25, 26, 27, 28, 29, 30], 45, 10, 3, 5, true, true));
eq('paginate 45 items, last page', () => paginate(range(45), 5, 10), page([41, 42, 43, 44, 45], 45, 10, 5, 5, true, false));
eq('paginate 40 items, last page', () => paginate(range(40), 4, 10), page([31, 32, 33, 34, 35, 36, 37, 38, 39, 40], 40, 10, 4, 4, true, false));
eq('paginate 40 items, page beyond end', () => paginate(range(40), 9, 10), page([31, 32, 33, 34, 35, 36, 37, 38, 39, 40], 40, 10, 4, 4, true, false));
eq('paginate page 0', () => paginate(range(45), 0, 10), page(range(10), 45, 10, 1, 5, false, true));
eq('paginate negative page', () => paginate(range(45), -3, 10), page(range(10), 45, 10, 1, 5, false, true));
eq('paginate fewer items than a page', () => paginate(['a', 'b', 'c'], 1, 10), page(['a', 'b', 'c'], 3, 10, 1, 1, false, false));
eq('paginate empty list', () => paginate([], 1, 10), page([], 0, 10, 1, 0, false, false));
eq('paginate empty list, page 3', () => paginate([], 3, 10), page([], 0, 10, 1, 0, false, false));
check('paginate does not mutate input', () => {
  const input = Object.freeze(range(12));
  const r = paginate(input, 2, 5);
  assert.deepStrictEqual(r.items, [6, 7, 8, 9, 10]);
});
throwsT('paginate pageSize 0', () => paginate(range(5), 1, 0), RangeError);
throwsT('paginate page 1.5', () => paginate(range(5), 1.5, 2), TypeError);

eq('formatRange(2, 10, 45)', () => formatRange(2, 10, 45), '11-20 of 45');
eq('formatRange(5, 10, 45)', () => formatRange(5, 10, 45), '41-45 of 45');
eq('formatRange(4, 10, 40)', () => formatRange(4, 10, 40), '31-40 of 40');
eq('formatRange(99, 10, 45)', () => formatRange(99, 10, 45), '41-45 of 45');
eq('formatRange(0, 10, 45)', () => formatRange(0, 10, 45), '1-10 of 45');
eq('formatRange(7, 1, 7)', () => formatRange(7, 1, 7), '7 of 7');
eq('formatRange(1, 10, 0)', () => formatRange(1, 10, 0), '0 of 0');
throwsT('formatRange pageSize 2.5', () => formatRange(1, 2.5, 10), RangeError);

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
