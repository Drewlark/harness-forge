import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let formatUtc, weekdayUtc, startOfUtcDay, localZoneName;
try {
  ({ formatUtc, weekdayUtc, startOfUtcDay, localZoneName } = await import('./when.mjs'));
} catch (err) {
  console.log(`FAIL import when.mjs: ${err && err.message}`);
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

const piDay = Date.UTC(2026, 2, 14, 15, 26, 53); // Sat 2026-03-14 15:26:53 UTC

eq('formatUtc(piDay)', () => formatUtc(piDay), '2026-03-14 15:26:53 UTC');
eq('formatUtc(0)', () => formatUtc(0), '1970-01-01 00:00:00 UTC');
eq('formatUtc(new year minus 1 ms)', () => formatUtc(Date.UTC(2027, 0, 1) - 1), '2026-12-31 23:59:59 UTC');
eq('formatUtc(leap day)', () => formatUtc(Date.UTC(2028, 1, 29, 7, 5, 9)), '2028-02-29 07:05:09 UTC');
eq('formatUtc(before the epoch)', () => formatUtc(Date.UTC(1969, 6, 20, 20, 17, 40)), '1969-07-20 20:17:40 UTC');

eq('weekdayUtc(piDay)', () => weekdayUtc(piDay), 'Sat');
eq('weekdayUtc(0)', () => weekdayUtc(0), 'Thu');
eq('weekdayUtc(late Sunday UTC)', () => weekdayUtc(Date.UTC(2026, 2, 15, 23, 30)), 'Sun');
eq('weekdayUtc(early Monday UTC)', () => weekdayUtc(Date.UTC(2026, 2, 16, 0, 30)), 'Mon');

eq('startOfUtcDay(piDay)', () => startOfUtcDay(piDay), Date.UTC(2026, 2, 14));
eq('startOfUtcDay(midnight)', () => startOfUtcDay(Date.UTC(2026, 2, 14)), Date.UTC(2026, 2, 14));
eq('startOfUtcDay(before the epoch)', () => startOfUtcDay(Date.UTC(1969, 11, 31, 18)), Date.UTC(1969, 11, 31));

// The report shows this event at 10:26 local time for our Chicago user (CDT, UTC-5).
eq('localZoneName(piDay)', () => localZoneName(piDay), 'America/Chicago');

for (const [name, fn] of Object.entries({ formatUtc, weekdayUtc, startOfUtcDay, localZoneName })) {
  check(`${name} rejects non-integer timestamps`, () => {
    for (const bad of [NaN, Infinity, 1.5, '0']) assert.throws(() => fn(bad), RangeError, `${name}(${fmt(bad)})`);
  });
}

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
