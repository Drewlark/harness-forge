import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const at = (nextCron, expr, after) => {
  const r = nextCron(expr, new Date(after));
  return r === null ? null : r.toISOString();
};
const is = (nextCron, expr, after, want) => assert.equal(at(nextCron, expr, after), want, `nextCron(${JSON.stringify(expr)}, ${after})`);
const throwsAs = (nextCron, expr, type) =>
  assert.throws(() => nextCron(expr, new Date('2026-03-10T08:00:00Z')), type, `nextCron(${JSON.stringify(expr)}) should throw ${type.name}`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'cron.mjs')).href),
  behaviors: {
    core: ({ nextCron }) => {
      const r = nextCron('30 9 * * *', new Date('2026-03-10T08:00:00Z'));
      assert.ok(r instanceof Date, 'result should be a Date');
      is(nextCron, '30 9 * * *', '2026-03-10T08:00:00Z', '2026-03-10T09:30:00.000Z');
      is(nextCron, '30 9 * * *', '2026-03-10T10:00:00Z', '2026-03-11T09:30:00.000Z');
      is(nextCron, '* * * * *', '2026-03-10T08:00:30Z', '2026-03-10T08:01:00.000Z');
      is(nextCron, '0 0 * * *', '2026-03-10T23:59:30Z', '2026-03-11T00:00:00.000Z');
    },
    'strictly-after': ({ nextCron }) => {
      is(nextCron, '30 9 * * *', '2026-03-10T09:30:00Z', '2026-03-11T09:30:00.000Z');
      is(nextCron, '30 9 * * *', '2026-03-10T09:29:59Z', '2026-03-10T09:30:00.000Z');
      is(nextCron, '* * * * *', '2026-03-10T08:00:00Z', '2026-03-10T08:01:00.000Z');
      is(nextCron, '30 9 * * *', '2026-03-10T09:30:00.500Z', '2026-03-11T09:30:00.000Z');
    },
    'lists-ranges': ({ nextCron }) => {
      is(nextCron, '0 9-17 * * *', '2026-03-10T16:30:00Z', '2026-03-10T17:00:00.000Z');
      is(nextCron, '0 9-17 * * *', '2026-03-10T17:30:00Z', '2026-03-11T09:00:00.000Z');
      is(nextCron, '0,30 * * * *', '2026-03-10T08:10:00Z', '2026-03-10T08:30:00.000Z');
      is(nextCron, '15 1-3,7 * * *', '2026-03-10T03:20:00Z', '2026-03-10T07:15:00.000Z');
      is(nextCron, '15 1-3,7 * * *', '2026-03-10T02:20:00Z', '2026-03-10T03:15:00.000Z');
    },
    steps: ({ nextCron }) => {
      is(nextCron, '*/15 * * * *', '2026-03-10T08:16:00Z', '2026-03-10T08:30:00.000Z');
      is(nextCron, '5-30/10 * * * *', '2026-03-10T08:06:00Z', '2026-03-10T08:15:00.000Z');
      is(nextCron, '5-30/10 * * * *', '2026-03-10T08:26:00Z', '2026-03-10T09:05:00.000Z');
      is(nextCron, '0 0 */10 * *', '2026-03-02T00:00:00Z', '2026-03-11T00:00:00.000Z');
      is(nextCron, '0 */7 * * *', '2026-03-10T15:00:00Z', '2026-03-10T21:00:00.000Z');
    },
    rollover: ({ nextCron }) => {
      is(nextCron, '0 0 31 * *', '2026-04-01T00:00:00Z', '2026-05-31T00:00:00.000Z');
      is(nextCron, '0 0 29 2 *', '2026-03-01T00:00:00Z', '2028-02-29T00:00:00.000Z');
      is(nextCron, '0 0 1 1 *', '2026-06-15T00:00:00Z', '2027-01-01T00:00:00.000Z');
      is(nextCron, '30 12 15 6 *', '2026-07-01T00:00:00Z', '2027-06-15T12:30:00.000Z');
    },
    'day-of-week': ({ nextCron }) => {
      is(nextCron, '0 8 * * 0', '2026-03-10T00:00:00Z', '2026-03-15T08:00:00.000Z');
      is(nextCron, '0 8 * * 6', '2026-03-10T00:00:00Z', '2026-03-14T08:00:00.000Z');
      is(nextCron, '0 8 * * 3', '2026-03-10T00:00:00Z', '2026-03-11T08:00:00.000Z');
      is(nextCron, '0 8 * * 2', '2026-03-10T09:00:00Z', '2026-03-17T08:00:00.000Z');
    },
    'dom-dow-or': ({ nextCron }) => {
      is(nextCron, '0 0 13 * 5', '2026-03-01T00:00:00Z', '2026-03-06T00:00:00.000Z');
      is(nextCron, '0 0 13 * 5', '2026-04-11T00:00:00Z', '2026-04-13T00:00:00.000Z');
      is(nextCron, '0 0 1 * 3', '2026-04-30T00:00:00Z', '2026-05-01T00:00:00.000Z');
      is(nextCron, '0 0 1-31 * 1', '2026-04-02T12:00:00Z', '2026-04-03T00:00:00.000Z');
    },
    validation: ({ nextCron }) => {
      for (const e of ['* * * *', '* * * * * *', '', 'abc * * * *', '1,,2 * * * *', '5- * * * *', '5/2 * * * *', '* * * * MON']) throwsAs(nextCron, e, SyntaxError);
      for (const e of ['* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 7', '60 * * * *', '5-2 * * * *', '*/0 * * * *']) throwsAs(nextCron, e, RangeError);
    },
    impossible: ({ nextCron }) => {
      assert.equal(nextCron('0 0 30 2 *', new Date('2026-03-01T00:00:00Z')), null);
      assert.equal(nextCron('0 0 31 4,6 *', new Date('2026-03-01T00:00:00Z')), null);
    },
  },
});
