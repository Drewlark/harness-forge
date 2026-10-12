import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const m = (home, away, homeScore, awayScore) => ({ home, away, homeScore, awayScore });
const names = (rows) => rows.map((r) => r.name);
const ranks = (rows) => rows.map((r) => r.rank);
const by = (rows, field) => Object.fromEntries(rows.map((r) => [r.name, r[field]]));

const SHARED = [m('amy', 'bob', 1, 0), m('amy', 'cid', 1, 0), m('bob', 'dan', 2, 0), m('cid', 'dan', 2, 0)];

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'leaderboard.mjs')).href),
  behaviors: {
    core: ({ standings }) => {
      assert.deepEqual(standings([m('ann', 'bob', 2, 1), m('ann', 'cid', 3, 0), m('bob', 'cid', 1, 0)]), [
        { rank: 1, name: 'ann', points: 6, played: 2, diff: 4 },
        { rank: 2, name: 'bob', points: 3, played: 2, diff: 0 },
        { rank: 3, name: 'cid', points: 0, played: 2, diff: -4 },
      ]);
      assert.deepEqual(standings([m('dan', 'eve', 0, 2)]), [
        { rank: 1, name: 'eve', points: 3, played: 1, diff: 2 },
        { rank: 2, name: 'dan', points: 0, played: 1, diff: -2 },
      ]);
      assert.deepEqual(standings([]), []);
    },
    draws: ({ standings }) => {
      const s = standings([m('ann', 'bob', 1, 1)]);
      assert.deepEqual(by(s, 'points'), { ann: 1, bob: 1 });
      assert.deepEqual(by(s, 'played'), { ann: 1, bob: 1 });
      const t = standings([m('ann', 'bob', 2, 2), m('ann', 'cid', 1, 0)]);
      assert.deepEqual(names(t), ['ann', 'bob', 'cid']);
      assert.deepEqual(by(t, 'points'), { ann: 4, bob: 1, cid: 0 });
    },
    'head-to-head': ({ standings }) => {
      const s = standings([m('zed', 'amy', 1, 0), m('amy', 'cid', 4, 0)]);
      assert.deepEqual(names(s), ['zed', 'amy', 'cid']);
      assert.deepEqual(ranks(s), [1, 2, 3]);
      const t = standings([m('ann', 'bob', 1, 0), m('ann', 'cid', 1, 0), m('bob', 'cid', 1, 0), m('bob', 'dan', 1, 0), m('cid', 'dan', 9, 0), m('cid', 'dan', 9, 0)]);
      assert.deepEqual(names(t), ['ann', 'bob', 'cid', 'dan']);
      assert.deepEqual(ranks(t), [1, 2, 3, 4]);
      assert.deepEqual(by(t, 'points'), { ann: 6, bob: 6, cid: 6, dan: 0 });
    },
    'score-diff': ({ standings }) => {
      const s = standings([m('zed', 'cid', 3, 0), m('amy', 'bob', 1, 0)]);
      assert.deepEqual(names(s), ['zed', 'amy', 'bob', 'cid']);
      assert.deepEqual(ranks(s), [1, 2, 3, 4]);
      assert.deepEqual(by(s, 'diff'), { zed: 3, amy: 1, bob: -1, cid: -3 });
    },
    'name-order': ({ standings }) => {
      assert.deepEqual(names(standings([m('dan', 'eve', 2, 0), m('ann', 'bob', 2, 0)])), ['ann', 'dan', 'bob', 'eve']);
      assert.deepEqual(names(standings([m('amy', 'cid', 1, 0), m('Zoe', 'bob', 1, 0)])), ['Zoe', 'amy', 'bob', 'cid']);
    },
    'shared-rank': ({ standings }) => {
      const s = standings(SHARED);
      assert.deepEqual(ranks(s), [1, 2, 2, 4]);
      assert.deepEqual(by(s, 'rank'), { amy: 1, bob: 2, cid: 2, dan: 4 });
      const t = standings([m('amy', 'cid', 1, 0), m('bob', 'dan', 1, 0)]);
      assert.deepEqual(ranks(t), [1, 1, 3, 3]);
      assert.deepEqual(by(t, 'rank'), { amy: 1, bob: 1, cid: 3, dan: 3 });
    },
    invalid: ({ standings }) => {
      const s = standings([
        m('ann', 'bob', 2, 0),
        m('ann', 'ann', 1, 0),
        m('', 'bob', 1, 0),
        { home: 'bob', homeScore: 1, awayScore: 0 },
        m(7, 'ann', 1, 0),
        m('bob', 'zed', -1, 0),
        m('zed', 'bob', 1.5, 0),
        m('zed', 'ann', '2', 0),
      ]);
      assert.deepEqual(s, [
        { rank: 1, name: 'ann', points: 3, played: 1, diff: 2 },
        { rank: 2, name: 'bob', points: 0, played: 1, diff: -2 },
      ]);
    },
    'top-n': ({ formatTop }) => {
      const tied = [m('amy', 'bob', 1, 0), m('amy', 'cid', 1, 0)];
      assert.equal(formatTop(tied, 1), '1. amy (6)');
      assert.equal(formatTop(tied, 2), '1. amy (6)\n2. bob (0)\n2. cid (0)');
      assert.equal(formatTop(tied, 5), '1. amy (6)\n2. bob (0)\n2. cid (0)');
      const plain = [m('ann', 'bob', 2, 1), m('ann', 'cid', 3, 0), m('bob', 'cid', 1, 0)];
      assert.equal(formatTop(plain, 2), '1. ann (6)\n2. bob (3)');
      assert.equal(formatTop([], 3), '');
    },
  },
});
