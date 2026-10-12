import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v);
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

function approx(fnName, input, expected) {
  check(`${fnName}(${fmt(input)})`, () => {
    let actual;
    try {
      actual = stats[fnName](input);
    } catch (e) {
      throw new Error(`expected ${fmt(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.ok(
      typeof actual === 'number' && Math.abs(actual - expected) < 1e-9,
      `expected ${fmt(expected)}, got ${fmt(actual)}`,
    );
  });
}

let stats;
try {
  stats = await import('./stats.mjs');
} catch (err) {
  console.log(`FAIL import stats.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

approx('mean', [1, 2, 3, 4], 2.5);
approx('mean', [-1, 1], 0);
approx('mean', [0.1, 0.2], 0.15);
approx('mean', [42], 42);

approx('median', [3, 1, 2], 2);
approx('median', [1, 2, 3, 4], 2.5);
approx('median', [10, 2, 9, 100], 9.5);
approx('median', [7], 7);
approx('median', [-5, -1, -3], -3);
approx('median', [5, 3, 1, 4], 4);
approx('median', [2, 2, 8, 8], 5);
approx('median', [1.5, 0.5], 1);

approx('mode', [1, 2, 2, 3], 2);
approx('mode', [3, 1, 3, 1], 1);
approx('mode', [5], 5);
approx('mode', [10, 9, 10, 9, 2], 9);
approx('mode', [-2, 4, -7], -7);

approx('variance', [2, 4, 4, 4, 5, 5, 7, 9], 4);
approx('variance', [1, 1, 1], 0);
approx('variance', [1, 2], 0.25);

for (const fnName of ['mean', 'median', 'mode', 'variance']) {
  check(`${fnName}([]) throws RangeError`, () => {
    assert.throws(() => stats[fnName]([]), RangeError);
  });
}

check('median does not mutate its input', () => {
  const input = [9, 1, 5, 3];
  const result = stats.median(input);
  assert.ok(Math.abs(result - 4) < 1e-9, `expected 4, got ${fmt(result)}`);
  assert.deepStrictEqual(input, [9, 1, 5, 3], `input changed to ${fmt(input)}`);
});

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
