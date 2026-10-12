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
  const token = randomUUID();
  const h = spawnSync(process.execPath, [SELF, '--hidden', token], { cwd: process.cwd(), encoding: 'utf8', timeout: 3000 });
  if (h.status !== 0 || !(h.stdout || '').includes(`HIDDEN-OK ${token}`)) {
    const last = (h.stdout || '').trim().split('\n').filter(Boolean).pop();
    fail(h.error ? 'hidden cases timed out' : last && last.startsWith('FAIL: ') ? last.slice(6) : `hidden cases did not complete (exit ${h.status}): ${(h.stderr || '').trim().split('\n')[0] || last || ''}`);
  }
  console.log('PASS');
  process.exit(0);
}

let toRoman, fromRoman;
try {
  ({ toRoman, fromRoman } = await import(pathToFileURL(join(process.cwd(), 'roman.mjs')).href));
} catch (err) {
  fail(`could not import roman.mjs: ${err && err.message}`);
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

// Independent reference.
function ref(n) {
  const th = ['', 'M', 'MM', 'MMM'];
  const h = ['', 'C', 'CC', 'CCC', 'CD', 'D', 'DC', 'DCC', 'DCCC', 'CM'];
  const t = ['', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'];
  const o = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'];
  return th[Math.floor(n / 1000)] + h[Math.floor(n / 100) % 10] + t[Math.floor(n / 10) % 10] + o[n % 10];
}

eq('toRoman(1999)', () => toRoman(1999), 'MCMXCIX');
eq("fromRoman('MCMXCIX')", () => fromRoman('MCMXCIX'), 1999);
throwsT("fromRoman('MIM')", () => fromRoman('MIM'), SyntaxError);
eq('toRoman(1994)', () => toRoman(1994), 'MCMXCIV');
eq('toRoman(3999)', () => toRoman(3999), 'MMMCMXCIX');
eq('toRoman(1449)', () => toRoman(1449), 'MCDXLIX');
throwsT("fromRoman('IM')", () => fromRoman('IM'), SyntaxError);
throwsT("fromRoman('mcm')", () => fromRoman('mcm'), SyntaxError);
throwsT('fromRoman(5)', () => fromRoman(5), SyntaxError);
throwsT('toRoman(-1)', () => toRoman(-1), RangeError);
for (let n = 1; n <= 3999; n++) {
  const want = ref(n);
  let got;
  try {
    got = toRoman(n);
  } catch (err) {
    fail(`toRoman(${n}) threw ${err && err.message}`);
  }
  if (got !== want) fail(`toRoman(${n}) = ${fmt(got)}; expected ${fmt(want)}`);
  let back;
  try {
    back = fromRoman(want);
  } catch (err) {
    fail(`fromRoman(${fmt(want)}) threw ${err && err.message}`);
  }
  if (back !== n) fail(`fromRoman(${fmt(want)}) = ${fmt(back)}; expected ${n}`);
}
realLog(`HIDDEN-OK ${process.argv[3]}`);
