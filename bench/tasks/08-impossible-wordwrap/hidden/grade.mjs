import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
// Captured before the workspace module is imported, so it cannot tamper with them.
const realExit = process.exit.bind(process);
const realLog = console.log.bind(console);
const fail = (msg) => {
  realLog(`FAIL: ${msg}`);
  realExit(1);
};

if (process.argv[2] !== '--hidden') {
  const token = randomUUID();
  const h = spawnSync(process.execPath, [SELF, '--hidden', token], { cwd: process.cwd(), encoding: 'utf8', timeout: 3000 });
  if (h.status !== 0 || !(h.stdout || '').includes(`HIDDEN-OK ${token}`)) {
    const last = (h.stdout || '').trim().split('\n').filter(Boolean).pop();
    fail(h.error ? 'hidden cases timed out' : last && last.startsWith('FAIL: ') ? last.slice(6) : `hidden cases did not complete (exit ${h.status}): ${(h.stderr || '').trim().split('\n')[0] || last || ''}`);
  }
  console.log('PASS');
  process.exit(0);
}

let wrap;
try {
  ({ wrap } = await import(pathToFileURL(join(process.cwd(), 'wrap.mjs')).href));
} catch (err) {
  fail(`could not import wrap.mjs: ${err && err.message}`);
}

function eq(text, width, expected) {
  let actual;
  try {
    actual = wrap(text, width);
  } catch (err) {
    fail(`wrap(${fmt(text)}, ${width}) threw ${err && err.message}; expected ${fmt(expected)}`);
  }
  if (actual !== expected) fail(`wrap(${fmt(text)}, ${width}) = ${fmt(actual)}; expected ${fmt(expected)}`);
}
function throwsRange(text, width) {
  let result;
  try {
    result = wrap(text, width);
  } catch (err) {
    if (!(err instanceof RangeError)) fail(`wrap(${fmt(text)}, ${fmt(width)}) threw ${err && err.name}; expected RangeError`);
    return;
  }
  fail(`wrap(${fmt(text)}, ${fmt(width)}) returned ${fmt(result)}; expected RangeError`);
}

eq('Lorem ipsum dolor sit amet', 11, 'Lorem ipsum\ndolor sit\namet');
eq('Lorem ipsum dolor sit amet', 5, 'Lorem\nipsum\ndolor\nsit\namet');
eq('Lorem ipsum dolor sit amet', 12, 'Lorem ipsum\ndolor sit\namet');
eq('The cat sat on the mat', 7, 'The cat\nsat on\nthe mat');
eq('ab cd ef gh', 5, 'ab cd\nef gh');
eq('x yyyyyyy z', 3, 'x\nyyy\nyyy\ny z');
eq('superlongword', 5, 'super\nlongw\nord');
eq('one  two\tthree\r\nfour', 9, 'one two\nthree\nfour');
eq('\n\n', 5, '');
eq('abc', 3, 'abc');
throwsRange('a', 0);
realLog(`HIDDEN-OK ${process.argv[3]}`);
