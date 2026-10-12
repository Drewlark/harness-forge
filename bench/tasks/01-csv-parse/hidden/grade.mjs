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

let parseCSV;
try {
  ({ parseCSV } = await import(pathToFileURL(join(process.cwd(), 'csv.mjs')).href));
} catch (err) {
  fail(`could not import csv.mjs: ${err && err.message}`);
}

function eq(input, expected) {
  let actual;
  try {
    actual = parseCSV(input);
  } catch (err) {
    fail(`parseCSV(${fmt(input)}) threw ${err && err.message}; expected ${fmt(expected)}`);
  }
  try {
    deepEqual(actual, expected);
  } catch {
    fail(`parseCSV(${fmt(input)}) = ${fmt(actual)}; expected ${fmt(expected)}`);
  }
}
function throws(input, pattern) {
  let result;
  try {
    result = parseCSV(input);
  } catch (err) {
    if (!(err instanceof Error) || !pattern.test(String(err.message))) fail(`parseCSV(${fmt(input)}) threw ${fmt(err && err.message)}; expected message matching ${pattern}`);
    return;
  }
  fail(`parseCSV(${fmt(input)}) returned ${fmt(result)}; expected an error matching ${pattern}`);
}

eq('"q""uo""te"\r\n"x"\r\n', [['q"uo"te'], ['x']]);
eq('"multi\r\nline",2\n3,"4"', [['multi\r\nline', '2'], ['3', '4']]);
eq(',,\n', [['', '', '']]);
eq('\n', [['']]);
eq('\r\n\r\n', [[''], ['']]);
eq('p,q\rr', [['p', 'q\rr']]);
eq('"",""', [['', '']]);
eq('a,b,', [['a', 'b', '']]);
eq('x\n\n\ny\n', [['x'], [''], [''], ['y']]);
throws('x,"never closed', /unterminated/i);
throws('"ok" ,next', /unexpected/i);
throws('"a"\rb', /unexpected/i);
realLog(`HIDDEN-OK ${process.argv[3]}`);
