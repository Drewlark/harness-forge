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

function approx(expr, expected) {
  check(`evaluate(${JSON.stringify(expr)})`, () => {
    let actual;
    try {
      actual = evaluate(expr);
    } catch (e) {
      throw new Error(`expected ${fmt(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.ok(
      typeof actual === 'number' && Math.abs(actual - expected) < 1e-9,
      `expected ${fmt(expected)}, got ${fmt(actual)}`,
    );
  });
}

function throws(expr, ErrorType) {
  check(`evaluate(${JSON.stringify(expr)}) throws ${ErrorType.name}`, () => {
    let actual;
    try {
      actual = evaluate(expr);
    } catch (e) {
      assert.ok(e instanceof ErrorType, `expected ${ErrorType.name}, but threw ${e && e.name}: ${e && e.message}`);
      return;
    }
    assert.fail(`expected ${ErrorType.name} to be thrown, got ${fmt(actual)}`);
  });
}

let evaluate;
try {
  ({ evaluate } = await import('./expr.mjs'));
  if (typeof evaluate !== 'function') throw new Error('expr.mjs does not export a function named evaluate');
} catch (err) {
  console.log(`FAIL import expr.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

approx('1 + 2', 3);
approx('2 + 3 * 4', 14);
approx('(2 + 3) * 4', 20);
approx('10 / 4', 2.5);
approx('10 - 4 - 3', 3);
approx('100 / 10 / 5', 2);
approx('2 ^ 3 ^ 2', 512);
approx('-2 ^ 2', -4);
approx('(-2) ^ 2', 4);
approx('2 ^ -1', 0.5);
approx('--3', 3);
approx('4 - -2', 6);
approx('7 % 3', 1);
approx('-7 % 3', -1);
approx('2 * 3 % 4', 2);
approx('0.5 + 0.25', 0.75);
approx(' \t 42 \n', 42);
approx('((1))', 1);
approx('2 * (3 + 4) ^ 2', 98);
approx('3.25*4', 13);

throws('', SyntaxError);
throws('   ', SyntaxError);
throws('1 +', SyntaxError);
throws('(1 + 2', SyntaxError);
throws('1 + 2)', SyntaxError);
throws('2 (3)', SyntaxError);
throws('1 2', SyntaxError);
throws('+1', SyntaxError);
throws('.5', SyntaxError);
throws('5.', SyntaxError);
throws('1.2.3', SyntaxError);
throws('3 $ 4', SyntaxError);
throws('()', SyntaxError);
throws('1 / 0 +', SyntaxError);
throws('1 / 0', RangeError);
throws('5 % (3 - 3)', RangeError);

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
