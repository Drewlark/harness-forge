import assert from 'node:assert/strict';
import { standings } from './leaderboard.mjs';

const m = (home, away, homeScore, awayScore) => ({ home, away, homeScore, awayScore });
const names = (rows) => rows.map((r) => r.name);
const ranks = (rows) => rows.map((r) => r.rank);

assert.deepEqual(standings([m('ann', 'bob', 2, 1), m('ann', 'cid', 3, 0), m('bob', 'cid', 1, 0)]), [
  { rank: 1, name: 'ann', points: 6, played: 2, diff: 4 },
  { rank: 2, name: 'bob', points: 3, played: 2, diff: 0 },
  { rank: 3, name: 'cid', points: 0, played: 2, diff: -4 },
]);

// zed and amy both have 3 points; zed won their match, amy has the better diff
assert.deepEqual(names(standings([m('zed', 'amy', 1, 0), m('amy', 'cid', 4, 0)])), ['zed', 'amy', 'cid']);

assert.deepEqual(names(standings([m('amy', 'cid', 1, 0), m('Zoe', 'bob', 1, 0)])), ['Zoe', 'amy', 'bob', 'cid']);

const s = standings([m('amy', 'bob', 1, 0), m('amy', 'cid', 1, 0), m('bob', 'dan', 2, 0), m('cid', 'dan', 2, 0)]);
assert.deepEqual(ranks(s), [1, 2, 2, 4]);

console.log('ok');
