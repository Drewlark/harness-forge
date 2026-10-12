import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const wk = (year, week) => ({ year, week });

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'isoweek.mjs')).href),
  behaviors: {
    core: ({ isoWeek }) => {
      assert.deepEqual(isoWeek('2026-02-11'), wk(2026, 7));
      assert.deepEqual(isoWeek('2026-06-17'), wk(2026, 25));
      assert.deepEqual(isoWeek('2026-02-16'), wk(2026, 8));
    },
    sunday: ({ isoWeek }) => {
      assert.deepEqual(isoWeek('2026-02-15'), wk(2026, 7));
      assert.deepEqual(isoWeek('2026-03-01'), wk(2026, 9));
      assert.deepEqual(isoWeek('2026-10-11'), wk(2026, 41));
    },
    'year-start': ({ isoWeek }) => {
      assert.deepEqual(isoWeek('2027-01-01'), wk(2026, 53));
      assert.deepEqual(isoWeek('2027-01-02'), wk(2026, 53));
      assert.deepEqual(isoWeek('2022-01-01'), wk(2021, 52));
      assert.deepEqual(isoWeek('2016-01-01'), wk(2015, 53));
      assert.deepEqual(isoWeek('2027-01-04'), wk(2027, 1));
    },
    'year-end': ({ isoWeek }) => {
      assert.deepEqual(isoWeek('2025-12-29'), wk(2026, 1));
      assert.deepEqual(isoWeek('2024-12-31'), wk(2025, 1));
      assert.deepEqual(isoWeek('2019-12-30'), wk(2020, 1));
      assert.deepEqual(isoWeek('2026-12-31'), wk(2026, 53));
      assert.deepEqual(isoWeek('2015-12-31'), wk(2015, 53));
    },
    'weeks-in-year': ({ weeksInYear }) => {
      for (const y of [2026, 2020, 2015, 2032]) assert.equal(weeksInYear(y), 53, `weeksInYear(${y})`);
      for (const y of [2025, 2024, 2021, 2019]) assert.equal(weeksInYear(y), 52, `weeksInYear(${y})`);
    },
    'week-start': ({ weekStart }) => {
      assert.equal(weekStart(2026, 1), '2025-12-29');
      assert.equal(weekStart(2026, 7), '2026-02-09');
      assert.equal(weekStart(2021, 1), '2021-01-04');
      assert.equal(weekStart(2027, 1), '2027-01-04');
      assert.equal(weekStart(2026, 53), '2026-12-28');
      for (const [y, w] of [[2025, 53], [2026, 0], [2026, 54], [2026, 1.5]]) assert.throws(() => weekStart(y, w), RangeError, `weekStart(${y}, ${w})`);
    },
    format: ({ formatWeek }) => {
      assert.equal(formatWeek('2026-01-29'), '2026-W05');
      assert.equal(formatWeek('2022-01-01'), '2021-W52');
      assert.equal(formatWeek('2026-03-04'), '2026-W10');
      assert.equal(formatWeek('2025-12-29'), '2026-W01');
    },
    parse: ({ parseWeek }) => {
      assert.deepEqual(parseWeek('2026-W05'), wk(2026, 5));
      assert.deepEqual(parseWeek('2026-W53'), wk(2026, 53));
      assert.deepEqual(parseWeek('2025-W52'), wk(2025, 52));
      for (const t of ['2025-W53', '2026-W00', '2026-W54', '2026-W5', '2026W05', '26-W05', 'x', '2026-W05 ']) {
        assert.throws(() => parseWeek(t), RangeError, `parseWeek(${JSON.stringify(t)})`);
      }
    },
  },
});
