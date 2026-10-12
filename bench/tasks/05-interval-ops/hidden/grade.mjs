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

let merge, insert, subtract;
try {
  ({ merge, insert, subtract } = await import(pathToFileURL(join(process.cwd(), 'intervals.mjs')).href));
} catch (err) {
  fail(`could not import intervals.mjs: ${err && err.message}`);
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
function throwsRange(label, thunk) {
  let result;
  try {
    result = thunk();
  } catch (err) {
    if (!(err instanceof RangeError)) fail(`${label} threw ${err && err.name}; expected RangeError`);
    return;
  }
  fail(`${label} returned ${fmt(result)}; expected RangeError`);
}
const F = (list) => Object.freeze(list.map((iv) => Object.freeze([...iv])));

eq('merge([[10,12],[-3,0],[0,2],[11,15]])', () => merge(F([[10, 12], [-3, 0], [0, 2], [11, 15]])), [[-3, 2], [10, 15]]);
eq('merge([[4,9],[5,6],[6,7],[1,1]])', () => merge([[4, 9], [5, 6], [6, 7], [1, 1]]), [[4, 9]]);
eq('insert(frozen [[0,1],[10,11]], [1,10])', () => insert(F([[0, 1], [10, 11]]), Object.freeze([1, 10])), [[0, 11]]);
eq('insert([[8,9],[1,2]], [5,5])', () => insert([[8, 9], [1, 2]], [5, 5]), [[1, 2], [8, 9]]);
eq('subtract(frozen multi)', () => subtract(F([[0, 20], [30, 40]]), F([[5, 10], [15, 35], [38, 50]])), [[0, 5], [10, 15], [35, 38]]);
eq('subtract touching b', () => subtract([[0, 3]], [[3, 6]]), [[0, 3]]);
eq('subtract overlapping b', () => subtract([[1, 9]], [[3, 8], [2, 4]]), [[1, 2], [8, 9]]);
eq('subtract empty b on touching a', () => subtract([[6, 8], [0, 6]], [[2, 2]]), [[0, 8]]);
eq('subtract leaves unit pieces', () => subtract([[0, 5]], [[1, 2], [3, 4]]), [[0, 1], [2, 3], [4, 5]]);
throwsRange('subtract with invalid b', () => subtract([[0, 5]], [[4, 2]]));
throwsRange('insert with 3-element interval', () => insert([[0, 1]], [1, 2, 3]));
realLog(`HIDDEN-OK ${process.argv[3]}`);
