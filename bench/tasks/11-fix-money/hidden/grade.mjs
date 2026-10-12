// Hidden grader for 11-fix-money. Run with cwd = agent workspace.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] !== '--hidden') {
  const vis = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), timeout: 2000, encoding: 'utf8' });
  if (vis.status !== 0) {
    console.log(`FAIL visible test.mjs ${vis.error ? 'timed out' : `exited with ${vis.status}`}`);
    process.exit(1);
  }
  const hid = spawnSync(process.execPath, [SELF, '--hidden'], { cwd: process.cwd(), timeout: 2000, encoding: 'utf8' });
  if (hid.status !== 0) {
    const last = (hid.stdout || '').trim().split('\n').filter(Boolean).pop();
    console.log(hid.error ? 'FAIL hidden checks timed out' : last || `FAIL hidden checks exited with ${hid.status}`);
    process.exit(1);
  }
  console.log('PASS');
  process.exit(0);
}

let m;
try {
  m = await import(pathToFileURL(path.resolve('money.mjs')).href);
} catch (e) {
  console.log(`FAIL hidden: cannot import money.mjs: ${e && e.message}`);
  process.exit(1);
}

const fmt = (v) => inspect(v, { depth: 5, breakLength: Infinity });
const failures = [];
function eq(name, thunk, expected) {
  try {
    const actual = thunk();
    if (!isDeepStrictEqual(actual, expected)) failures.push(`${name} = ${fmt(actual)}, expected ${fmt(expected)}`);
  } catch (e) {
    failures.push(`${name} threw ${e && e.name}: ${e && e.message}, expected ${fmt(expected)}`);
  }
}
function throws(name, thunk, ErrorType) {
  try {
    const actual = thunk();
    failures.push(`${name} = ${fmt(actual)}, expected ${ErrorType.name}`);
  } catch (e) {
    if (!(e instanceof ErrorType)) failures.push(`${name} threw ${e && e.name}, expected ${ErrorType.name}`);
  }
}

eq('parse("0.29")', () => m.parse('0.29'), 29);
eq('parse("$1,000,000.01")', () => m.parse('$1,000,000.01'), 100000001);
eq('parse("-12.3")', () => m.parse('-12.3'), -1230);
eq('parse("-$4.35")', () => m.parse('-$4.35'), -435);
throws('parse("12,34.00")', () => m.parse('12,34.00'), Error);
eq('format(-123456)', () => m.format(-123456), '-$1,234.56');
eq('format(99)', () => m.format(99), '$0.99');
eq('format(100000000)', () => m.format(100000000), '$1,000,000.00');
eq('format(-1000000)', () => m.format(-1000000), '-$10,000.00');
eq('format(parse("-$9,876,543.21"))', () => m.format(m.parse('-$9,876,543.21')), '-$9,876,543.21');
eq('allocate(20, [1, 1, 1])', () => m.allocate(20, [1, 1, 1]), [7, 7, 6]);
eq('allocate(11, [2, 1, 1])', () => m.allocate(11, [2, 1, 1]), [5, 3, 3]);
eq('allocate(1, [1, 1])', () => m.allocate(1, [1, 1]), [1, 0]);
eq('allocate(3, [7, 6, 2])', () => m.allocate(3, [7, 6, 2]), [2, 1, 0]);
eq('allocate(3, [12, 3, 12])', () => m.allocate(3, [12, 3, 12]), [2, 0, 1]);
eq('allocate(1001, [0, 3, 0, 4])', () => m.allocate(1001, [0, 3, 0, 4]), [0, 429, 0, 572]);
throws('allocate(5, [0])', () => m.allocate(5, [0]), RangeError);
throws('allocate(5, [1.5, 1])', () => m.allocate(5, [1.5, 1]), RangeError);

if (failures.length) {
  console.log(`FAIL hidden (${failures.length} case(s)): ${failures[0]}`);
  process.exit(1);
}
console.log('hidden ok');
