import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

const ZONES = ['America/New_York', 'Asia/Tokyo', 'Pacific/Auckland'];

if (process.argv[2] !== '--child') {
  // Parent: run the whole suite once per time zone, each in its own process (in parallel).
  const self = fileURLToPath(import.meta.url);
  const runZone = (tz) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [self, '--child'], {
        env: { ...process.env, TZ: tz },
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('close', (code, signal) => resolve({ tz, stdout, stderr, signal }));
    });
  const runs = await Promise.all(ZONES.map(runZone));
  let passed = 0;
  let total = 0;
  for (const { tz, stdout, stderr, signal } of runs) {
    const lines = stdout.split('\n');
    for (const line of lines) if (line && !line.startsWith('RESULT ')) console.log(line);
    const result = lines.find((l) => l.startsWith('RESULT '));
    if (result) {
      const [p, t] = result.slice(7).split('/').map(Number);
      passed += p;
      total += t;
    } else {
      total += 1;
      const why = signal ? 'timed out (infinite loop?)' : `crashed: ${stderr.trim().split('\n')[0]}`;
      console.log(`FAIL [TZ=${tz}] suite ${why}`);
    }
  }
  console.log(`${passed}/${total} passed`);
  if (passed !== total) process.exit(1);
  console.log('ok');
  process.exit(0);
}

// Child: run every case in the current TZ.
const TZ = process.env.TZ;
const fmt = (v) => inspect(v);
let total = 0;
let failed = 0;

function check(name, fn) {
  total++;
  try {
    fn();
  } catch (err) {
    failed++;
    console.log(`FAIL [TZ=${TZ}] ${name}\n  ${String(err && err.message).split('\n')[0]}`);
  }
}

function eq(name, thunk, expected) {
  check(name, () => {
    let actual;
    try {
      actual = thunk();
    } catch (e) {
      throw new Error(`expected ${fmt(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.deepStrictEqual(actual, expected, `expected ${fmt(expected)}, got ${fmt(actual)}`);
  });
}

function throws(name, thunk, ErrorType) {
  check(`${name} throws ${ErrorType.name}`, () => {
    let actual;
    try {
      actual = thunk();
    } catch (e) {
      assert.ok(e instanceof ErrorType, `expected ${ErrorType.name}, but threw ${e && e.name}: ${e && e.message}`);
      return;
    }
    assert.fail(`expected ${ErrorType.name} to be thrown, got ${fmt(actual)}`);
  });
}

let d;
try {
  d = await import('./dates.mjs');
} catch (err) {
  console.log(`FAIL [TZ=${TZ}] import dates.mjs: ${err && err.message}`);
  console.log('RESULT 0/1');
  process.exit(0);
}

eq('daysBetween("2024-01-01", "2024-01-31")', () => d.daysBetween('2024-01-01', '2024-01-31'), 30);
eq('daysBetween("2024-03-01", "2024-04-01")', () => d.daysBetween('2024-03-01', '2024-04-01'), 31);
eq('daysBetween("2024-09-01", "2024-10-01")', () => d.daysBetween('2024-09-01', '2024-10-01'), 30);
eq('daysBetween("2024-12-31", "2024-01-01")', () => d.daysBetween('2024-12-31', '2024-01-01'), -365);
eq('daysBetween("2023-12-31", "2024-01-01")', () => d.daysBetween('2023-12-31', '2024-01-01'), 1);
eq('addDays("2024-02-28", 1)', () => d.addDays('2024-02-28', 1), '2024-02-29');
eq('addDays("2023-02-28", 1)', () => d.addDays('2023-02-28', 1), '2023-03-01');
eq('addDays("2024-12-31", 1)', () => d.addDays('2024-12-31', 1), '2025-01-01');
eq('addDays("2024-03-01", -1)', () => d.addDays('2024-03-01', -1), '2024-02-29');
eq('addDays("2024-01-15", 0)', () => d.addDays('2024-01-15', 0), '2024-01-15');
eq('addDays("2024-03-09", 2)', () => d.addDays('2024-03-09', 2), '2024-03-11');
eq('weekdayName("2024-01-01")', () => d.weekdayName('2024-01-01'), 'Monday');
eq('weekdayName("2024-06-15")', () => d.weekdayName('2024-06-15'), 'Saturday');
eq('weekdayName("2000-02-29")', () => d.weekdayName('2000-02-29'), 'Tuesday');
eq('businessDaysBetween("2024-01-05", "2024-01-08")', () => d.businessDaysBetween('2024-01-05', '2024-01-08'), 1);
eq('businessDaysBetween("2024-01-01", "2024-01-01")', () => d.businessDaysBetween('2024-01-01', '2024-01-01'), 0);
eq('businessDaysBetween("2024-01-01", "2024-01-31")', () => d.businessDaysBetween('2024-01-01', '2024-01-31'), 22);
eq('businessDaysBetween("2024-01-10", "2024-01-05")', () => d.businessDaysBetween('2024-01-10', '2024-01-05'), 0);
throws('addDays("2023-02-29", 1)', () => d.addDays('2023-02-29', 1), RangeError);
throws('weekdayName("1900-02-29")', () => d.weekdayName('1900-02-29'), RangeError);
throws('daysBetween("2024-1-01", "2024-01-02")', () => d.daysBetween('2024-1-01', '2024-01-02'), TypeError);
throws('weekdayName("2024-13-01")', () => d.weekdayName('2024-13-01'), RangeError);

console.log(`RESULT ${total - failed}/${total}`);
