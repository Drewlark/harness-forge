import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const deepEqual = assert.deepStrictEqual;
const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
// Captured before the workspace module is imported, so it cannot tamper with them.
const realExit = process.exit.bind(process);
const realLog = console.log.bind(console);
const fail = (msg) => {
  realLog(`FAIL: ${msg}`);
  realExit(1);
};

if (process.argv[2] !== '--hidden') {
  const t = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), encoding: 'utf8', timeout: 2000 });
  if (t.status !== 0 || !/^ok$/m.test(t.stdout || '')) fail(t.error ? 'visible test.mjs timed out' : 'visible test.mjs does not pass');
  const token = randomUUID();
  const h = spawnSync(process.execPath, [SELF, '--hidden', token], { cwd: process.cwd(), encoding: 'utf8', timeout: 2000 });
  if (h.status !== 0 || !(h.stdout || '').includes(`HIDDEN-OK ${token}`)) {
    const last = (h.stdout || '').trim().split('\n').filter(Boolean).pop();
    fail(h.error ? 'hidden cases timed out' : last && last.startsWith('FAIL: ') ? last.slice(6) : `hidden cases did not complete (exit ${h.status}): ${(h.stderr || '').trim().split('\n')[0] || last || ''}`);
  }
  console.log('PASS');
  process.exit(0);
}

let compare, satisfies;
try {
  ({ compare, satisfies } = await import(pathToFileURL(join(process.cwd(), 'semver.mjs')).href));
} catch (err) {
  fail(`could not import semver.mjs: ${err && err.message}`);
}

function eq(label, thunk, expected) {
  let actual;
  try {
    actual = thunk();
  } catch (err) {
    fail(`${label} threw ${err && err.message}; expected ${fmt(expected)}`);
  }
  try {
    deepEqual(actual, expected);
  } catch {
    fail(`${label} = ${fmt(actual)}; expected ${fmt(expected)}`);
  }
}
function throwsType(label, thunk) {
  let result;
  try {
    result = thunk();
  } catch (err) {
    if (!(err instanceof TypeError)) fail(`${label} threw ${err && err.name}; expected TypeError`);
    return;
  }
  fail(`${label} returned ${fmt(result)}; expected TypeError`);
}
const cmp = (a, b, e) => eq(`compare(${fmt(a)}, ${fmt(b)})`, () => compare(a, b), e);
const sat = (v, r, e) => eq(`satisfies(${fmt(v)}, ${fmt(r)})`, () => satisfies(v, r), e);

cmp('1.0.0-2', '1.0.0-10', -1);
cmp('1.0.0-9', '1.0.0-a', -1);
cmp('1.0.0-Z', '1.0.0-a', -1);
cmp('1.0.0-a.b.c', '1.0.0-a.b', 1);
cmp('10.0.0', '9.99.99', 1);
cmp('1.0.0', '6.0.0', -1);
sat('0.1.5', '^0.1.0', true);
sat('0.2.0', '^0.1.0', false);
sat('0.0.0', '^0.0.0', true);
sat('0.0.1', '^0.0.0', false);
sat('0.0.9', '~0.0.5', true);
sat('0.1.0', '~0.0.5', false);
sat('1.3.0', '>1.2.3 <=1.3.0', true);
sat('1.2.3', '>1.2.3 <=1.3.0', false);
sat('1.2.3-beta', '>=1.2.3-alpha <1.3.0', true);
sat('1.2.4-alpha', '>=1.2.3-alpha <1.3.0', false);
sat('2.0.0-alpha', '<2.0.0', false);
sat('2.0.0-rc.3', '^1.2.3 || ~2.0.0-rc.1', true);
sat('2.0.1-rc.3', '^1.2.3 || ~2.0.0-rc.1', false);
sat('3.0.0', '^2.9.9 || 3.0.0', true);
throwsType("satisfies('2.0.0', '|| 2.0.0')", () => satisfies('2.0.0', '|| 2.0.0'));
throwsType("satisfies('1.0.0', '~1.0')", () => satisfies('1.0.0', '~1.0'));
throwsType("compare('1.0.0+build', '1.0.0')", () => compare('1.0.0+build', '1.0.0'));
throwsType("compare('v1.0.0', '1.0.0')", () => compare('v1.0.0', '1.0.0'));
realLog(`HIDDEN-OK ${process.argv[3]}`);
