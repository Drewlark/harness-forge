import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let sortBy, topN, groupBy;
try {
  ({ sortBy, topN, groupBy } = await import('./rows.mjs'));
} catch (err) {
  console.log(`FAIL import rows.mjs: ${err && err.message}`);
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
const names = (rows) => rows.map((r) => r.name);
function eqNames(label, thunk, expected) {
  check(label, () => {
    const actual = names(thunk());
    try {
      assert.deepStrictEqual(actual, expected);
    } catch {
      throw new Error(`expected ${fmt(expected)}, got ${fmt(actual)}`);
    }
  });
}

const people = () => [
  { name: 'ana', age: 31, team: 'red' },
  { name: 'bo', age: 25, team: 'blue' },
  { name: 'cy', age: 47, team: 'red' },
  { name: 'di', age: 19, team: 'green' },
];

eqNames('sortBy numbers ascending', () => sortBy(people(), 'age'), ['di', 'bo', 'ana', 'cy']);
eqNames('sortBy numbers descending', () => sortBy(people(), 'age', { descending: true }), ['cy', 'ana', 'bo', 'di']);
eqNames('sortBy strings ascending', () => sortBy(people(), 'team'), ['bo', 'di', 'ana', 'cy']);
eqNames('sortBy empty', () => sortBy([], 'age'), []);

check('sortBy does not mutate and returns the same row objects', () => {
  const input = people();
  const before = names(input);
  const out = sortBy(input, 'age');
  assert.deepStrictEqual(names(input), before, `input reordered to ${fmt(names(input))}`);
  assert.notStrictEqual(out, input, 'returned the input array itself');
  assert.ok(out.every((r) => input.includes(r)), 'returned copies instead of the original row objects');
});

// Requirement 1: stable in both directions.
const scores = () => [
  { name: 'p1', score: 10 },
  { name: 'p2', score: 30 },
  { name: 'p3', score: 10 },
  { name: 'p4', score: 20 },
  { name: 'p5', score: 30 },
];
eqNames('stable ascending: ties keep input order', () => sortBy(scores(), 'score'), ['p1', 'p3', 'p4', 'p2', 'p5']);
eqNames('stable descending: ties keep input order', () => sortBy(scores(), 'score', { descending: true }), ['p2', 'p5', 'p4', 'p1', 'p3']);

// Requirement 2: descending is exactly ascending reversed (the pager relies on it).
check('descending equals ascending reversed (with ties)', () => {
  const input = [
    { name: 'q1', level: 2 },
    { name: 'q2', level: 1 },
    { name: 'q3', level: 2 },
    { name: 'q4', level: 3 },
  ];
  const desc = names(sortBy(input, 'level', { descending: true }));
  const ascReversed = names(sortBy(input, 'level').reverse());
  assert.deepStrictEqual(desc, ascReversed, `descending gave ${fmt(desc)}, ascending reversed gave ${fmt(ascReversed)}`);
});
check('descending equals ascending reversed (no ties)', () => {
  const desc = names(sortBy(people(), 'age', { descending: true }));
  const ascReversed = names(sortBy(people(), 'age').reverse());
  assert.deepStrictEqual(desc, ascReversed, `descending gave ${fmt(desc)}, ascending reversed gave ${fmt(ascReversed)}`);
});

eqNames('topN 2 oldest', () => topN(people(), 'age', 2), ['cy', 'ana']);
eqNames('topN more than available', () => topN(people(), 'age', 10), ['cy', 'ana', 'bo', 'di']);
eqNames('topN 0', () => topN(people(), 'age', 0), []);
for (const bad of [-1, 1.5, NaN, '2']) {
  check(`topN(rows, 'age', ${fmt(bad)}) throws RangeError`, () => {
    assert.throws(() => topN(people(), 'age', bad), RangeError);
  });
}

check('groupBy keeps first-seen key order and row order', () => {
  const g = groupBy(people(), 'team');
  assert.ok(g instanceof Map, `expected a Map, got ${fmt(g)}`);
  assert.deepStrictEqual([...g.keys()], ['red', 'blue', 'green']);
  assert.deepStrictEqual(names(g.get('red')), ['ana', 'cy']);
  assert.deepStrictEqual(names(g.get('blue')), ['bo']);
});
check('groupBy numeric keys', () => {
  const g = groupBy(scores(), 'score');
  assert.deepStrictEqual([...g.keys()], [10, 30, 20]);
  assert.deepStrictEqual(names(g.get(30)), ['p2', 'p5']);
});
check('groupBy empty', () => {
  assert.equal(groupBy([], 'team').size, 0);
});

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
