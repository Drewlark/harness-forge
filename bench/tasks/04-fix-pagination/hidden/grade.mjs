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

let pageCount, paginate, formatRange;
try {
  ({ pageCount, paginate, formatRange } = await import(pathToFileURL(join(process.cwd(), 'paginate.mjs')).href));
} catch (err) {
  fail(`could not import paginate.mjs: ${err && err.message}`);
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
function throwsT(label, thunk, ErrorType) {
  let result;
  try {
    result = thunk();
  } catch (err) {
    if (!(err instanceof ErrorType)) fail(`${label} threw ${err && err.name}; expected ${ErrorType.name}`);
    return;
  }
  fail(`${label} returned ${fmt(result)}; expected ${ErrorType.name}`);
}
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
const letters = 'abcdefghijkl'.split('');

eq('pageCount(100, 25)', () => pageCount(100, 25), 4);
eq('pageCount(101, 25)', () => pageCount(101, 25), 5);
eq('paginate(12 letters, 2, 6)', () => paginate(letters, 2, 6), { items: ['g', 'h', 'i', 'j', 'k', 'l'], page: 2, pageSize: 6, total: 12, totalPages: 2, hasPrev: true, hasNext: false });
eq('paginate(range(7), 3, 3)', () => paginate(range(7), 3, 3), { items: [7], page: 3, pageSize: 3, total: 7, totalPages: 3, hasPrev: true, hasNext: false });
eq('paginate(range(5), -1, 5)', () => paginate(range(5), -1, 5), { items: [1, 2, 3, 4, 5], page: 1, pageSize: 5, total: 5, totalPages: 1, hasPrev: false, hasNext: false });
eq('paginate([], 0, 5)', () => paginate([], 0, 5), { items: [], page: 1, pageSize: 5, total: 0, totalPages: 0, hasPrev: false, hasNext: false });
eq('formatRange(3, 4, 9)', () => formatRange(3, 4, 9), '9 of 9');
eq('formatRange(2, 4, 8)', () => formatRange(2, 4, 8), '5-8 of 8');
eq('formatRange(-2, 5, 0)', () => formatRange(-2, 5, 0), '0 of 0');
eq('formatRange(10, 3, 10)', () => formatRange(10, 3, 10), '10 of 10');
eq('formatRange(-4, 6, 20)', () => formatRange(-4, 6, 20), '1-6 of 20');
throwsT('paginate(range(3), 1, -2)', () => paginate(range(3), 1, -2), RangeError);
throwsT('formatRange(1.2, 10, 5)', () => formatRange(1.2, 10, 5), TypeError);
realLog(`HIDDEN-OK ${process.argv[3]}`);
