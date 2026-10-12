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

function sorts(deps, expected) {
  check(`order(${fmt(deps)})`, () => {
    let actual;
    try {
      actual = order(deps);
    } catch (e) {
      throw new Error(`expected ${fmt(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.deepStrictEqual(actual, expected, `expected ${fmt(expected)}, got ${fmt(actual)}`);
  });
}

function cycle(deps, message) {
  check(`order(${fmt(deps)}) throws cycle`, () => {
    let actual;
    try {
      actual = order(deps);
    } catch (e) {
      assert.ok(e instanceof Error, `expected an Error, got ${fmt(e)}`);
      assert.equal(e.message, message, `expected message ${fmt(message)}, got ${fmt(e.message)}`);
      return;
    }
    assert.fail(`expected Error ${fmt(message)}, got ${fmt(actual)}`);
  });
}

let order;
try {
  ({ order } = await import('./toposort.mjs'));
  if (typeof order !== 'function') throw new Error('toposort.mjs does not export a function named order');
} catch (err) {
  console.log(`FAIL import toposort.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

sorts({}, []);
sorts({ a: [] }, ['a']);
sorts({ b: ['a'] }, ['a', 'b']);
sorts({ c: [], b: [], a: [] }, ['a', 'b', 'c']);
sorts(
  { build: ['compile', 'lint'], compile: ['fetch'], lint: ['fetch'], test: ['build'] },
  ['fetch', 'compile', 'lint', 'build', 'test'],
);
sorts({ a: ['z'], b: [] }, ['b', 'z', 'a']);
sorts({ a: ['b', 'b'] }, ['b', 'a']);
sorts({ a: [], B: [] }, ['B', 'a']);
sorts({ a2: [], a10: [] }, ['a10', 'a2']);
sorts({ d: ['a', 'c'], c: ['b'], e: [] }, ['a', 'b', 'c', 'd', 'e']);

cycle({ a: ['b'], b: ['c'], c: ['a'] }, 'cycle: a -> b -> c -> a');
cycle({ a: ['a'] }, 'cycle: a -> a');
cycle({ start: ['x'], x: ['y'], y: ['x'] }, 'cycle: x -> y -> x');
cycle({ a: ['y'], y: ['x'], x: ['z'], z: ['y'] }, 'cycle: x -> z -> y -> x');
cycle({ d: ['e'], e: ['d'], b: ['c'], c: ['b'] }, 'cycle: b -> c -> b');
cycle({ a: ['c', 'b'], b: ['a'], c: [] }, 'cycle: a -> b -> a');

check('non-array prerequisites throw TypeError', () => {
  assert.throws(() => order({ a: 'b' }), TypeError);
});

check('does not mutate input', () => {
  const deps = { b: ['c', 'a'], a: [], c: ['a'] };
  const snapshot = structuredClone(deps);
  const result = order(deps);
  assert.deepStrictEqual(result, ['a', 'c', 'b'], `expected ['a','c','b'], got ${fmt(result)}`);
  assert.deepStrictEqual(deps, snapshot, `input was mutated: ${fmt(deps)}`);
});

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
