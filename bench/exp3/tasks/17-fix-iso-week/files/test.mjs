import assert from 'node:assert/strict';
import { isoWeek, weekStart } from './isoweek.mjs';

assert.deepEqual(isoWeek('2026-02-11'), { year: 2026, week: 7 });

assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53 });
assert.deepEqual(isoWeek('2022-01-01'), { year: 2021, week: 52 });

assert.deepEqual(isoWeek('2025-12-29'), { year: 2026, week: 1 });
assert.deepEqual(isoWeek('2026-12-31'), { year: 2026, week: 53 });

assert.equal(weekStart(2026, 1), '2025-12-29');
assert.equal(weekStart(2021, 1), '2021-01-04');
assert.throws(() => weekStart(2026, 0), RangeError);

console.log('ok');
