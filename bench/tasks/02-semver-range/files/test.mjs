import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let compare, satisfies;
try {
  ({ compare, satisfies } = await import('./semver.mjs'));
} catch (err) {
  console.log(`FAIL import semver.mjs: ${err && err.message}`);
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

function throwsType(label, thunk) {
  check(label, () => {
    let result;
    try {
      result = thunk();
    } catch (err) {
      if (!(err instanceof TypeError)) throw new Error(`expected TypeError, got ${err && err.name}: ${err && err.message}`);
      return;
    }
    throw new Error(`expected TypeError to be thrown, got ${fmt(result)}`);
  });
}

const cmp = (a, b, expected) => eq(`compare(${fmt(a)}, ${fmt(b)})`, () => compare(a, b), expected);
const sat = (v, r, expected) => eq(`satisfies(${fmt(v)}, ${fmt(r)})`, () => satisfies(v, r), expected);

cmp('1.0.0', '2.0.0', -1);
cmp('2.1.0', '2.0.9', 1);
cmp('1.10.0', '1.9.0', 1);
cmp('1.2.3', '1.2.3', 0);
cmp('1.0.0-alpha', '1.0.0', -1);
cmp('1.0.0', '1.0.0-rc.1', 1);
cmp('1.0.0-alpha', '1.0.0-alpha', 0);
const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
for (let i = 0; i + 1 < chain.length; i++) {
  cmp(chain[i], chain[i + 1], -1);
  cmp(chain[i + 1], chain[i], 1);
}
throwsType("compare('1.2', '1.0.0')", () => compare('1.2', '1.0.0'));
throwsType("compare('01.0.0', '1.0.0')", () => compare('01.0.0', '1.0.0'));
throwsType("compare('1.0.0-', '1.0.0')", () => compare('1.0.0-', '1.0.0'));

sat('1.2.3', '1.2.3', true);
sat('1.2.4', '=1.2.3', false);
sat('1.5.0', '>=1.2.3 <2.0.0', true);
sat('2.0.0', '>=1.2.3 <2.0.0', false);
sat('1.2.3', '>1.2.3', false);
sat('1.3.0', '<=1.3.0', true);
sat('0.9.0', '<1.0.0 || >=3.0.0', true);
sat('3.1.0', '<1.0.0 || >=3.0.0', true);
sat('2.0.0', '<1.0.0 || >=3.0.0', false);
sat('1.5.0', '  >=1.0.0    <2.0.0  ||   3.0.0 ', true);
sat('1.9.9', '^1.2.3', true);
sat('2.0.0', '^1.2.3', false);
sat('1.2.2', '^1.2.3', false);
sat('0.2.9', '^0.2.3', true);
sat('0.3.0', '^0.2.3', false);
sat('0.0.3', '^0.0.3', true);
sat('0.0.4', '^0.0.3', false);
sat('1.2.9', '~1.2.3', true);
sat('1.3.0', '~1.2.3', false);
sat('1.2.3-beta.4', '^1.2.3-beta.2', true);
sat('1.2.3-beta.1', '^1.2.3-beta.2', false);
sat('1.2.4-beta', '^1.2.3-beta.2', false);
sat('1.2.3', '^1.2.3-beta.2', true);
sat('2.0.0-rc.1', '>=1.0.0', false);
throwsType("satisfies('1.0.0', '>>1.0.0')", () => satisfies('1.0.0', '>>1.0.0'));
throwsType("satisfies('1.0.0', '1.0.0 ||')", () => satisfies('1.0.0', '1.0.0 ||'));
throwsType("satisfies('1.0', '^1.0.0')", () => satisfies('1.0', '^1.0.0'));

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
