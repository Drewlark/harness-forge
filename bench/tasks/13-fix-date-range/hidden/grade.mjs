// Hidden grader for 13-fix-date-range. Run with cwd = agent workspace.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const ZONES = ['America/Los_Angeles', 'Asia/Kolkata', 'Australia/Lord_Howe'];

if (process.argv[2] !== '--hidden') {
  const vis = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), timeout: 2500, encoding: 'utf8' });
  if (vis.status !== 0) {
    console.log(`FAIL visible test.mjs ${vis.error ? 'timed out' : `exited with ${vis.status}`}`);
    process.exit(1);
  }
  const runZone = (tz) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [SELF, '--hidden'], {
        cwd: process.cwd(),
        env: { ...process.env, TZ: tz },
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (c) => (out += c));
      child.on('close', (code, signal) => resolve({ tz, code, signal, out }));
    });
  for (const r of await Promise.all(ZONES.map(runZone))) {
    if (r.code !== 0) {
      const last = r.out.trim().split('\n').filter(Boolean).pop();
      console.log(r.signal ? `FAIL hidden checks timed out [TZ=${r.tz}]` : `${last || 'FAIL hidden checks crashed'} [TZ=${r.tz}]`);
      process.exit(1);
    }
  }
  console.log('PASS');
  process.exit(0);
}

let d;
try {
  d = await import(pathToFileURL(path.resolve('dates.mjs')).href);
} catch (e) {
  console.log(`FAIL hidden: cannot import dates.mjs: ${e && e.message}`);
  process.exit(1);
}

const fmt = (v) => inspect(v);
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

eq('daysBetween("2000-01-01", "2001-01-01")', () => d.daysBetween('2000-01-01', '2001-01-01'), 366);
eq('daysBetween("1900-01-01", "1900-03-01")', () => d.daysBetween('1900-01-01', '1900-03-01'), 59);
eq('daysBetween("2024-11-10", "2024-10-01")', () => d.daysBetween('2024-11-10', '2024-10-01'), -40);
eq('addDays("2000-02-28", 2)', () => d.addDays('2000-02-28', 2), '2000-03-01');
eq('addDays("2024-01-01", -1)', () => d.addDays('2024-01-01', -1), '2023-12-31');
eq('addDays("2024-10-27", 7)', () => d.addDays('2024-10-27', 7), '2024-11-03');
eq('addDays("2023-03-31", 366)', () => d.addDays('2023-03-31', 366), '2024-03-31');
eq('weekdayName("2024-03-10")', () => d.weekdayName('2024-03-10'), 'Sunday');
eq('weekdayName("2025-07-04")', () => d.weekdayName('2025-07-04'), 'Friday');
eq('weekdayName("2400-02-29")', () => d.weekdayName('2400-02-29'), 'Tuesday');
eq('businessDaysBetween("2024-03-08", "2024-03-11")', () => d.businessDaysBetween('2024-03-08', '2024-03-11'), 1);
eq('businessDaysBetween("2024-02-23", "2024-03-04")', () => d.businessDaysBetween('2024-02-23', '2024-03-04'), 6);
eq('businessDaysBetween("2024-01-06", "2024-01-07")', () => d.businessDaysBetween('2024-01-06', '2024-01-07'), 0);
eq('businessDaysBetween("2024-01-07", "2024-01-08")', () => d.businessDaysBetween('2024-01-07', '2024-01-08'), 1);
eq('businessDaysBetween("2024-01-02", "2024-01-03")', () => d.businessDaysBetween('2024-01-02', '2024-01-03'), 1);
throws('daysBetween("2100-02-29", "2100-03-01")', () => d.daysBetween('2100-02-29', '2100-03-01'), RangeError);
throws('addDays("2024-04-31", 1)', () => d.addDays('2024-04-31', 1), RangeError);
throws('weekdayName(20240101)', () => d.weekdayName(20240101), TypeError);

if (failures.length) {
  console.log(`FAIL hidden (${failures.length} case(s)): ${failures[0]}`);
  process.exit(1);
}
console.log('hidden ok');
