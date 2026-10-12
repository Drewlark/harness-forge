import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const throwsSyntax = (fn, text) => assert.throws(() => fn(text), SyntaxError, `parseDuration(${JSON.stringify(text)}) should throw SyntaxError`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'duration.mjs')).href),
  behaviors: {
    core: ({ parseDuration }) => {
      assert.equal(parseDuration('1h30m'), 5_400_000);
      assert.equal(parseDuration('45s'), 45_000);
      assert.equal(parseDuration('2h'), 7_200_000);
    },
    'all-units': ({ parseDuration }) => {
      assert.equal(parseDuration('1d'), 86_400_000);
      assert.equal(parseDuration('250ms'), 250);
      assert.equal(parseDuration('1m'), 60_000);
      assert.equal(parseDuration('2d3h4m5s6ms'), 2 * 86_400_000 + 3 * 3_600_000 + 4 * 60_000 + 5_000 + 6);
      assert.equal(parseDuration('1s5ms'), 1_005);
      assert.equal(parseDuration('1h5ms'), 3_600_005);
    },
    whitespace: ({ parseDuration }) => {
      assert.equal(parseDuration(' 1h 30m '), 5_400_000);
      assert.equal(parseDuration('1d\t2h'), 93_600_000);
      assert.equal(parseDuration('  10s'), 10_000);
    },
    decimals: ({ parseDuration }) => {
      assert.equal(parseDuration('1.5h'), 5_400_000);
      assert.equal(parseDuration('0.5s'), 500);
      assert.equal(parseDuration('1h0.25m'), 3_615_000);
    },
    order: ({ parseDuration }) => {
      throwsSyntax(parseDuration, '30m1h');
      throwsSyntax(parseDuration, '1h1h');
      throwsSyntax(parseDuration, '5s1d');
    },
    invalid: ({ parseDuration }) => {
      for (const t of ['', '   ', '10', '5y', 'h', '1h30', 'abc', '1h-30m', '--1h']) throwsSyntax(parseDuration, t);
    },
    negative: ({ parseDuration }) => {
      assert.equal(parseDuration('-1h30m'), -5_400_000);
      assert.equal(parseDuration('-45s'), -45_000);
    },
    format: ({ formatDuration }) => {
      assert.equal(formatDuration(5_400_000), '1h30m');
      assert.equal(formatDuration(1_500), '1s500ms');
      assert.equal(formatDuration(0), '0s');
      assert.equal(formatDuration(-90_000), '-1m30s');
      assert.equal(formatDuration(86_400_000 + 1), '1d1ms');
      assert.equal(formatDuration(3_600_000), '1h');
    },
  },
});
