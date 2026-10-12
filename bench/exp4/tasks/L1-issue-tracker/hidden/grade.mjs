/**
 * Hidden grader for L1-issue-tracker (backlog). Run with the workspace as the working directory:
 *   node grade.mjs <final-message-file>
 *
 * Met when: every PLAN.md item's check passes, every item is ticked, every regression check passes
 * (existing behaviour described in BEHAVIOR.md that the work is likely to break), and the full test
 * suite held here (hidden/full-suite.mjs; files/test.mjs is a subset of it) passes against the
 * workspace modules. Each check runs in its own Node process with a timeout; the success token
 * arrives in argv and is removed before any workspace code is imported.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const MODULES = ['errors', 'clock', 'ids', 'store', 'query', 'format', 'csv', 'jsonio', 'cli'];
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

// ---- helpers used inside checks ----
let M; // loaded workspace modules
const keys = (issues) => issues.map((i) => i.key);
function throwsCode(fn, code, what = '') {
  let err;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  assert.ok(err !== undefined, `expected ${code} ${what}but nothing was thrown`);
  assert.ok(err instanceof M.errors.TrackerError, `expected a TrackerError ${code} ${what}but got ${inspect(err).split('\n')[0]}`);
  assert.equal(err.code, code, `wrong code ${what}`);
  return err;
}
function mk(start = '2026-03-01T09:00:00.000Z', prefix = 'ISS') {
  const clock = M.clock.manualClock(start);
  return { store: new M.store.IssueStore({ clock, prefix }), clock };
}
function sample() {
  const { store, clock } = mk();
  store.create({ title: 'Login page crashes', priority: 'urgent', labels: ['bug', 'ui'], assignee: 'ann', estimate: 30, description: 'Happens on Safari' });
  clock.advance(10 * MIN);
  store.create({ title: 'Add dark mode', labels: ['feature', 'ui'], estimate: 20 });
  clock.advance(10 * MIN);
  store.create({ title: 'Typo on signup page', priority: 'low', labels: ['bug'], assignee: 'bob' });
  clock.advance(10 * MIN);
  store.create({ title: 'Export to CSV', status: 'in_progress', priority: 'high', assignee: 'ann', estimate: 5, description: 'The login page needs it too' });
  clock.advance(10 * MIN);
  store.create({ title: 'Crash on save', status: 'blocked', priority: 'high', labels: ['bug', 'crash'] });
  clock.advance(10 * MIN);
  store.create({ title: 'Old cleanup', status: 'closed', priority: 'low', assignee: 'cy' });
  clock.advance(10 * MIN);
  return { store, clock };
}
const find = (store, q, o) => keys(store.find(q, o));

const ITEMS = {
  'title-cleanup': {
    n: 1,
    check() {
      const { store } = mk();
      assert.equal(store.create({ title: '  Fix \t login\n page ' }).title, 'Fix login page');
      assert.equal(store.update('ISS-1', { title: '  a   b\t\tc ' }).title, 'a b c');
      throwsCode(() => store.create({ title: '   ' }), 'EMPTY_TITLE', 'for a blank title ');
      throwsCode(() => store.update('ISS-1', { title: '\n\t ' }), 'EMPTY_TITLE', 'for a blank title in update ');
      assert.equal(store.get('ISS-1').title, 'a b c');
      assert.equal(store.create({ title: 'ok' }).key, 'ISS-2');
    },
  },
  'title-length': {
    n: 2,
    check() {
      const { store } = mk();
      const t120 = 'x'.repeat(120);
      assert.equal(store.create({ title: t120 }).title, t120);
      throwsCode(() => store.create({ title: 'y'.repeat(121) }), 'TITLE_TOO_LONG', 'for 121 characters ');
      assert.equal(store.create({ title: '   ' + t120 + '   ' }).title, t120);
      assert.equal(store.create({ title: 'a' + ' '.repeat(200) + 'b' }).title, 'a b');
      throwsCode(() => store.update('ISS-1', { title: 'z'.repeat(130) }), 'TITLE_TOO_LONG', 'in update ');
      assert.equal(store.get('ISS-1').title, t120);
      assert.equal(store.size, 3);
      assert.equal(store.create({ title: 'n' }).key, 'ISS-4');
    },
  },
  'label-normalize': {
    n: 3,
    check() {
      const { store } = mk();
      assert.deepEqual(store.create({ title: 'a', labels: ['UI', 'bug', ' ui ', 'Bug'] }).labels, ['bug', 'ui']);
      assert.deepEqual(store.get('ISS-1').labels, ['bug', 'ui']);
      assert.deepEqual(store.update('ISS-1', { labels: ['Zeta', 'alpha', 'ALPHA'] }).labels, ['alpha', 'zeta']);
      assert.deepEqual(store.get('ISS-1').labels, ['alpha', 'zeta']);
      assert.deepEqual(store.create({ title: 'b', labels: ['b10', 'b2', 'a-1', 'B2'] }).labels, ['a-1', 'b10', 'b2']);
    },
  },
  'label-syntax': {
    n: 4,
    check() {
      const { store } = mk();
      for (const bad of ['needs review', '-x', 'a_b', '   ', 'x'.repeat(31), 'bug!']) {
        throwsCode(() => store.create({ title: 't', labels: ['ok', bad] }), 'BAD_LABEL', `for ${JSON.stringify(bad)} `);
      }
      assert.deepEqual(store.create({ title: 't', labels: ['x'.repeat(30), '9lives', 'a-b-c'] }).labels, ['9lives', 'a-b-c', 'x'.repeat(30)]);
      const eleven = Array.from({ length: 11 }, (_, i) => `l${i}`);
      throwsCode(() => store.create({ title: 't', labels: eleven }), 'TOO_MANY_LABELS', 'for 11 labels ');
      const ten = [...eleven.slice(0, 10), 'L3', ' l4 '];
      assert.equal(store.create({ title: 't', labels: ten }).labels.length, 10);
      throwsCode(() => store.update('ISS-1', { labels: ['fine', 'not fine'] }), 'BAD_LABEL', 'in update ');
      throwsCode(() => store.update('ISS-1', { labels: eleven }), 'TOO_MANY_LABELS', 'in update ');
      assert.equal(store.get('ISS-1').labels.length, 3);
      assert.equal(store.size, 2);
    },
  },
  'estimate-text': {
    n: 5,
    check() {
      const { store } = mk();
      const cases = { '30m': 30, '2h': 120, '1d 4h': 720, '2h30m': 150, '1d 2h 15m': 615, ' 45m ': 45, '1d4h': 720, '0m': 0, '3d': 1440, '1h 5m': 65 };
      for (const [text, minutes] of Object.entries(cases)) assert.equal(store.create({ title: 't', estimate: text }).estimate, minutes, text);
      for (const bad of ['', '2x', '4h 1d', '1.5h', 'h', '2H', '30', '1m 2h', '-1h', '1d 2h 3m 4m']) {
        throwsCode(() => store.create({ title: 't', estimate: bad }), 'BAD_ESTIMATE', `for ${JSON.stringify(bad)} `);
      }
      assert.equal(store.create({ title: 't', estimate: 90 }).estimate, 90);
      throwsCode(() => store.create({ title: 't', estimate: -1 }), 'BAD_ESTIMATE', 'for -1 ');
      assert.equal(store.update('ISS-1', { estimate: '1h' }).estimate, 60);
      assert.equal(store.update('ISS-1', { estimate: null }).estimate, null);
    },
  },
  transitions: {
    n: 6,
    check() {
      const allowed = {
        open: ['in_progress', 'blocked', 'closed'],
        in_progress: ['open', 'blocked', 'closed'],
        blocked: ['open', 'in_progress'],
        closed: ['open'],
      };
      const statuses = Object.keys(allowed);
      for (const from of statuses) {
        for (const to of statuses) {
          const { store, clock } = mk();
          const issue = store.create({ title: 'orig', status: from, priority: 'low' });
          clock.advance(MIN);
          if (from === to || allowed[from].includes(to)) {
            assert.equal(store.update(issue.key, { status: to }).status, to, `${from} -> ${to}`);
          } else {
            throwsCode(() => store.update(issue.key, { status: to, title: 'changed', priority: 'high' }), 'BAD_TRANSITION', `for ${from} -> ${to} `);
            const after = store.get(issue.key);
            assert.equal(after.status, from);
            assert.equal(after.title, 'orig');
            assert.equal(after.priority, 'low');
            assert.equal(after.updated, issue.updated);
          }
        }
      }
    },
  },
  'closed-at': {
    n: 7,
    check() {
      const { store, clock } = mk();
      const a = store.create({ title: 'a' });
      assert.ok(Object.hasOwn(a, 'closedAt'), 'create result has closedAt');
      assert.equal(a.closedAt, null);
      const b = store.create({ title: 'b', status: 'closed' });
      assert.equal(b.closedAt, '2026-03-01T09:00:00.000Z');
      clock.advance(5 * MIN);
      assert.equal(store.update('ISS-1', { status: 'closed' }).closedAt, '2026-03-01T09:05:00.000Z');
      clock.advance(5 * MIN);
      assert.equal(store.update('ISS-1', { title: 'renamed' }).closedAt, '2026-03-01T09:05:00.000Z');
      assert.equal(store.get('ISS-1').closedAt, '2026-03-01T09:05:00.000Z');
      clock.advance(5 * MIN);
      assert.equal(store.update('ISS-1', { status: 'open' }).closedAt, null);
      assert.equal(store.update('ISS-1', { status: 'in_progress' }).closedAt, null);
      assert.deepEqual(store.list().map((i) => i.closedAt), [null, '2026-03-01T09:00:00.000Z']);
    },
  },
  'noop-update': {
    n: 8,
    check() {
      const { store, clock } = mk();
      const a = store.create({ title: 'Same', priority: 'high', labels: ['bug', 'ui'], assignee: 'ann', estimate: 30 });
      clock.advance(MIN);
      assert.equal(store.update('ISS-1', { priority: 'high' }).updated, a.updated);
      assert.equal(store.update('ISS-1', {}).updated, a.updated);
      assert.equal(store.update('ISS-1', { title: 'Same', labels: ['bug', 'ui'], assignee: 'ANN', estimate: 30, status: 'open', description: '' }).updated, a.updated);
      assert.equal(store.get('ISS-1').updated, a.updated);
      assert.equal(store.update('ISS-1', { priority: 'low', title: 'Same' }).updated, '2026-03-01T09:01:00.000Z');
      clock.advance(MIN);
      assert.equal(store.update('ISS-1', { labels: ['bug'] }).updated, '2026-03-01T09:02:00.000Z');
    },
  },
  history: {
    n: 9,
    check() {
      const { store, clock } = mk();
      store.create({ title: 'Old', assignee: 'ann', labels: ['bug'] });
      store.create({ title: 'Other' });
      assert.deepEqual(store.history('ISS-1'), []);
      clock.advance(MIN);
      store.update('ISS-1', { priority: 'high', title: 'New', assignee: 'Bob' });
      clock.advance(MIN);
      store.update('ISS-1', { priority: 'high' });
      throwsCode(() => store.update('ISS-1', { priority: 'nope' }), 'BAD_PRIORITY');
      clock.advance(MIN);
      store.update('ISS-1', { labels: ['bug', 'ui'], estimate: 15 });
      const t1 = '2026-03-01T09:01:00.000Z';
      const t3 = '2026-03-01T09:03:00.000Z';
      const expected = [
        { at: t1, field: 'title', from: 'Old', to: 'New' },
        { at: t1, field: 'priority', from: 'medium', to: 'high' },
        { at: t1, field: 'assignee', from: 'ann', to: 'bob' },
        { at: t3, field: 'labels', from: ['bug'], to: ['bug', 'ui'] },
        { at: t3, field: 'estimate', from: null, to: 15 },
      ];
      const h = store.history('ISS-1');
      assert.deepEqual(h, expected);
      h[3].to.push('hacked');
      h[0].to = 'hacked';
      h.length = 0;
      assert.deepEqual(store.history('ISS-1'), expected);
      assert.deepEqual(store.history('ISS-2'), []);
      throwsCode(() => store.history('ISS-9'), 'NOT_FOUND', 'for an unknown key ');
      store.delete('ISS-1');
      throwsCode(() => store.history('ISS-1'), 'NOT_FOUND', 'for a deleted issue ');
    },
  },
  'delete-unknown': {
    n: 10,
    check() {
      const { store } = mk();
      store.create({ title: 'a' });
      store.create({ title: 'b' });
      store.create({ title: 'c' });
      throwsCode(() => store.delete('ISS-99'), 'NOT_FOUND', 'for an unknown key ');
      assert.equal(store.size, 3);
      assert.equal(store.delete('ISS-3'), true);
      throwsCode(() => store.delete('ISS-3'), 'NOT_FOUND', 'for a deleted key ');
      assert.equal(store.size, 2);
      assert.equal(store.create({ title: 'd' }).key, 'ISS-4');
    },
  },
  'flexible-keys': {
    n: 11,
    check() {
      const { store } = mk();
      for (let i = 0; i < 7; i++) store.create({ title: `t${i + 1}` });
      assert.equal(store.get(' iss-3 ').key, 'ISS-3');
      assert.equal(store.get('Iss-3').title, 't3');
      assert.equal(store.get('ISS-007').key, 'ISS-7');
      assert.equal(store.update('iss-2', { priority: 'high' }).priority, 'high');
      assert.equal(store.get('ISS-2').priority, 'high');
      assert.equal(store.delete('  iSS-1'), true);
      assert.equal(store.size, 6);
      for (const bad of ['ISS3', 'ISS-', '-3', 'ISS-3a', 42, null, '', 'ISS 3']) {
        throwsCode(() => store.get(bad), 'BAD_KEY', `for ${inspect(bad)} `);
      }
      throwsCode(() => store.update('ISS3', { priority: 'low' }), 'BAD_KEY', 'in update ');
      throwsCode(() => store.delete('ISS-'), 'BAD_KEY', 'in delete ');
      throwsCode(() => store.get('BUG-2'), 'NOT_FOUND', 'for another prefix ');
      throwsCode(() => store.get('iss-99'), 'NOT_FOUND', 'for an unknown number ');
      throwsCode(() => store.delete('bug-2'), 'NOT_FOUND', 'for another prefix in delete ');
      assert.equal(store.size, 6);
    },
  },
  sorting: {
    n: 12,
    check() {
      const { store, clock } = mk();
      store.create({ title: 'beta', priority: 'high', status: 'blocked' }); // 1
      clock.advance(MIN);
      store.create({ title: 'Alpha', priority: 'low', status: 'closed' }); // 2
      clock.advance(MIN);
      store.create({ title: 'gamma', priority: 'high' }); // 3
      clock.set('2026-02-01T00:00:00.000Z');
      store.create({ title: 'alpha', priority: 'urgent', status: 'in_progress' }); // 4
      clock.set('2026-03-05T00:00:00.000Z');
      store.update('ISS-2', { priority: 'medium' });
      const sorted = (sort) => keys(store.list({ sort }));
      assert.deepEqual(sorted('key'), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4']);
      assert.deepEqual(sorted('-key'), ['ISS-4', 'ISS-3', 'ISS-2', 'ISS-1']);
      assert.deepEqual(sorted('title'), ['ISS-2', 'ISS-4', 'ISS-1', 'ISS-3']);
      assert.deepEqual(sorted('-title'), ['ISS-3', 'ISS-1', 'ISS-2', 'ISS-4']);
      assert.deepEqual(sorted('status'), ['ISS-3', 'ISS-4', 'ISS-1', 'ISS-2']);
      assert.deepEqual(sorted('-status'), ['ISS-2', 'ISS-1', 'ISS-4', 'ISS-3']);
      assert.deepEqual(sorted('priority'), ['ISS-2', 'ISS-1', 'ISS-3', 'ISS-4']);
      assert.deepEqual(sorted('-priority'), ['ISS-4', 'ISS-1', 'ISS-3', 'ISS-2']);
      assert.deepEqual(sorted('created'), ['ISS-4', 'ISS-1', 'ISS-2', 'ISS-3']);
      assert.deepEqual(sorted('-created'), ['ISS-3', 'ISS-2', 'ISS-1', 'ISS-4']);
      assert.deepEqual(sorted('updated'), ['ISS-4', 'ISS-1', 'ISS-3', 'ISS-2']);
      assert.deepEqual(sorted('-updated'), ['ISS-2', 'ISS-3', 'ISS-1', 'ISS-4']);
      assert.deepEqual(sorted(undefined), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4']);
      assert.deepEqual(keys(store.list()), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4']);
      assert.deepEqual(keys(store.find('-xyz', { sort: '-priority' })), ['ISS-4', 'ISS-1', 'ISS-3', 'ISS-2']);
      assert.deepEqual(keys(store.find('alpha', { sort: '-title' })), ['ISS-2', 'ISS-4']);
      for (const bad of ['colour', 'Priority', '--key', '+key', 'key ', 3]) throwsCode(() => store.list({ sort: bad }), 'BAD_SORT', `for ${inspect(bad)} `);
      throwsCode(() => store.find('', { sort: 'size' }), 'BAD_SORT', 'in find ');
    },
  },
  'bulk-update': {
    n: 13,
    check() {
      const { store, clock } = sample();
      const before = store.list();
      assert.equal(store.bulkUpdate('label:bug', { priority: 'high' }), 2);
      assert.deepEqual(store.list().map((i) => i.priority), ['high', 'medium', 'high', 'high', 'high', 'low']);
      assert.equal(store.get('ISS-5').updated, before[4].updated);
      assert.equal(store.get('ISS-1').updated, clock());
      assert.equal(store.bulkUpdate('label:bug', { priority: 'high' }), 0);
      assert.equal(store.bulkUpdate('label:nothing', { priority: 'low' }), 0);
      clock.advance(MIN);
      const mid = store.list();
      throwsCode(() => store.bulkUpdate('label:bug', { status: 'closed', assignee: 'zed' }), 'BAD_TRANSITION', 'when one issue cannot move ');
      assert.deepEqual(store.list(), mid);
      throwsCode(() => store.bulkUpdate('label:bug', { priority: 'nope' }), 'BAD_PRIORITY');
      throwsCode(() => store.bulkUpdate('status:nope', { priority: 'low' }), 'BAD_QUERY');
      assert.deepEqual(store.list(), mid);
      assert.equal(store.bulkUpdate('label:ui', { assignee: 'Dee' }), 2);
      assert.deepEqual(store.list().map((i) => i.assignee), ['dee', 'dee', 'bob', 'ann', null, 'cy']);
    },
  },
  negation: {
    n: 14,
    check() {
      const { store } = sample();
      assert.deepEqual(find(store, '-label:bug'), ['ISS-2', 'ISS-4', 'ISS-6']);
      assert.deepEqual(find(store, '-status:closed'), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4', 'ISS-5']);
      assert.deepEqual(find(store, '-crash'), ['ISS-2', 'ISS-3', 'ISS-4', 'ISS-6']);
      assert.deepEqual(find(store, 'label:ui -assignee:ann'), ['ISS-2']);
      assert.deepEqual(find(store, '-priority:high -priority:low'), ['ISS-1', 'ISS-2']);
    },
  },
  'multi-values': {
    n: 15,
    check() {
      const { store } = sample();
      assert.deepEqual(find(store, 'status:open,blocked'), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-5']);
      assert.deepEqual(find(store, 'label:feature,crash'), ['ISS-2', 'ISS-5']);
      assert.deepEqual(find(store, 'priority:high,urgent'), ['ISS-1', 'ISS-4', 'ISS-5']);
      assert.deepEqual(find(store, 'assignee:ann,bob'), ['ISS-1', 'ISS-3', 'ISS-4']);
      assert.deepEqual(find(store, '-label:bug,feature'), ['ISS-4', 'ISS-6']);
      assert.deepEqual(find(store, 'status:open,closed label:bug'), ['ISS-1', 'ISS-3']);
      for (const bad of ['status:open,', 'label:,bug', 'priority:high,,low', 'status:open,done']) throwsCode(() => store.find(bad), 'BAD_QUERY', `for ${bad} `);
    },
  },
  'priority-compare': {
    n: 16,
    check() {
      const { store } = sample();
      assert.deepEqual(find(store, 'priority:>=high'), ['ISS-1', 'ISS-4', 'ISS-5']);
      assert.deepEqual(find(store, 'priority:>medium'), ['ISS-1', 'ISS-4', 'ISS-5']);
      assert.deepEqual(find(store, 'priority:>high'), ['ISS-1']);
      assert.deepEqual(find(store, 'priority:<medium'), ['ISS-3', 'ISS-6']);
      assert.deepEqual(find(store, 'priority:<=medium'), ['ISS-2', 'ISS-3', 'ISS-6']);
      assert.deepEqual(find(store, 'priority:>=LOW'), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4', 'ISS-5', 'ISS-6']);
      for (const bad of ['priority:>=big', 'priority:>', 'priority:<=', 'priority:=>high']) throwsCode(() => store.find(bad), 'BAD_QUERY', `for ${bad} `);
    },
  },
  phrases: {
    n: 17,
    check() {
      const { store } = sample();
      assert.deepEqual(find(store, 'safari'), ['ISS-1']);
      assert.deepEqual(find(store, 'login'), ['ISS-1', 'ISS-4']);
      assert.deepEqual(find(store, '"login page"'), ['ISS-1', 'ISS-4']);
      assert.deepEqual(find(store, '"LOGIN PAGE" crashes'), ['ISS-1']);
      assert.deepEqual(find(store, '"page login"'), []);
      assert.deepEqual(find(store, 'page login'), ['ISS-1', 'ISS-4']);
      assert.deepEqual(find(store, '"page crashes"'), ['ISS-1']);
      assert.deepEqual(find(store, '-"login page"'), ['ISS-2', 'ISS-3', 'ISS-5', 'ISS-6']);
      assert.deepEqual(find(store, '"on s"'), ['ISS-1', 'ISS-3', 'ISS-5']);
      for (const bad of ['"login page', 'label:bug "x', '-"open']) throwsCode(() => store.find(bad), 'BAD_QUERY', `for ${bad} `);
    },
  },
  'assignee-none-me': {
    n: 18,
    check() {
      const { store } = sample();
      assert.deepEqual(find(store, 'assignee:none'), ['ISS-2', 'ISS-5']);
      assert.deepEqual(find(store, 'assignee:me', { me: 'Ann' }), ['ISS-1', 'ISS-4']);
      assert.deepEqual(find(store, 'assignee:me', { me: 'cy' }), ['ISS-6']);
      assert.deepEqual(find(store, 'assignee:none,bob'), ['ISS-2', 'ISS-3', 'ISS-5']);
      assert.deepEqual(find(store, '-assignee:none'), ['ISS-1', 'ISS-3', 'ISS-4', 'ISS-6']);
      assert.deepEqual(find(store, '-assignee:me,none', { me: 'ann' }), ['ISS-3', 'ISS-6']);
      throwsCode(() => store.find('assignee:me'), 'BAD_QUERY', 'without the me option ');
    },
  },
  'date-filters': {
    n: 19,
    check() {
      const { store, clock } = mk('2026-03-04T23:30:00.000Z');
      store.create({ title: 'a' }); // 1: 03-04
      clock.advance(40 * MIN);
      store.create({ title: 'b' }); // 2: 03-05 00:10
      clock.set('2026-03-05T23:59:59.000Z');
      store.create({ title: 'c' }); // 3: 03-05
      clock.set('2026-03-07T12:00:00.000Z');
      store.create({ title: 'd' }); // 4: 03-07
      store.update('ISS-1', { priority: 'high' }); // 1 updated 03-07
      assert.deepEqual(find(store, 'created:2026-03-05'), ['ISS-2', 'ISS-3']);
      assert.deepEqual(find(store, 'created:>2026-03-05'), ['ISS-4']);
      assert.deepEqual(find(store, 'created:>=2026-03-05'), ['ISS-2', 'ISS-3', 'ISS-4']);
      assert.deepEqual(find(store, 'created:<2026-03-05'), ['ISS-1']);
      assert.deepEqual(find(store, 'created:<=2026-03-05'), ['ISS-1', 'ISS-2', 'ISS-3']);
      assert.deepEqual(find(store, 'updated:<2026-03-07'), ['ISS-2', 'ISS-3']);
      assert.deepEqual(find(store, 'updated:2026-03-07'), ['ISS-1', 'ISS-4']);
      assert.deepEqual(find(store, 'created:2026-03-06'), []);
      for (const bad of ['created:2026-3-5', 'created:2026-02-30', 'created:yesterday', 'updated:>', 'created:2026-03-05T00:00', 'updated:<2026-13-01']) {
        throwsCode(() => store.find(bad), 'BAD_QUERY', `for ${bad} `);
      }
    },
  },
  'unknown-fields': {
    n: 20,
    check() {
      const { store } = sample();
      const e1 = throwsCode(() => store.find('foo:bar'), 'BAD_QUERY', 'for foo:bar ');
      assert.match(e1.message, /foo/);
      const e2 = throwsCode(() => store.find('label:bug -colour:red'), 'BAD_QUERY', 'for -colour:red ');
      assert.match(e2.message, /colour/);
      const e3 = throwsCode(() => store.find('title:login'), 'BAD_QUERY', 'for title:login ');
      assert.match(e3.message, /title/);
      assert.deepEqual(find(store, 'label:bug status:open'), ['ISS-1', 'ISS-3']);
    },
  },
  'table-width': {
    n: 21,
    check() {
      const issue = (key, title) => ({ key, title, status: 'open', priority: 'low', labels: [], assignee: null, estimate: null, description: '', created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', closedAt: null });
      const long = 'A very long title that keeps going and going on';
      const t40 = 'B'.repeat(40);
      const out = M.format.formatTable([issue('ISS-1', long), issue('ISS-2', t40), issue('ISS-3', 'short')]).split('\n');
      const pad = (s) => s.padEnd(40);
      assert.equal(out[0], `KEY    STATUS  PRIORITY  ${pad('TITLE')}  ASSIGNEE`);
      assert.equal(out[1], `-----  ------  --------  ${'-'.repeat(40)}  --------`);
      assert.equal(out[2], `ISS-1  open    low       ${long.slice(0, 39)}…  -`);
      assert.equal(out[3], `ISS-2  open    low       ${t40}  -`);
      assert.equal(out[4], `ISS-3  open    low       ${pad('short')}  -`);
      assert.equal(M.format.formatTable([issue('ISS-1', 'x'.repeat(41))]).split('\n')[2], `ISS-1  open    low       ${'x'.repeat(39)}…  -`);
    },
  },
  'estimate-format': {
    n: 22,
    check() {
      const f = M.format.formatEstimate;
      const cases = [[570, '1d 1h 30m'], [480, '1d'], [90, '1h 30m'], [45, '45m'], [0, '0m'], [485, '1d 5m'], [960, '2d'], [61, '1h 1m'], [60, '1h'], [540, '1d 1h']];
      for (const [m, s] of cases) assert.equal(f(m), s, String(m));
      assert.equal(f(null), '-');
      assert.equal(f(undefined), '-');
      const { store } = mk();
      store.create({ title: 't', estimate: 90 });
      assert.match(M.format.formatDetail(store.get('ISS-1')), /^Estimate: 1h 30m$/m);
    },
  },
  'csv-quoting': {
    n: 23,
    check() {
      const issue = (key, title, labels = []) => ({ key, title, status: 'open', priority: 'low', labels, assignee: null, estimate: null, description: '', created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', closedAt: null });
      const titles = ['plain', 'a, b', 'say "hi"', 'line1\nline2', 'cr\r\nlf', '"', ',', 'x""y', 'tail,'];
      const issues = titles.map((t, i) => issue(`ISS-${i + 1}`, t));
      const csv = M.csv.toCSV(issues);
      const lines = csv.split('\n');
      assert.equal(lines[1], 'ISS-1,plain,open,low,,,,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z');
      assert.equal(lines[2], 'ISS-2,"a, b",open,low,,,,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z');
      assert.equal(lines[3], 'ISS-3,"say ""hi""",open,low,,,,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z');
      assert.equal(lines[4], 'ISS-4,"line1');
      assert.ok(csv.endsWith('\n'));
      assert.deepEqual(M.csv.fromCSV(csv).map((r) => r.title), titles);
      assert.deepEqual(M.csv.fromCSV(csv.replace(/\n(?=ISS-|$)/g, '\r\n')).map((r) => r.title), titles);
      const rec = M.csv.fromCSV('key,title,status,priority,labels,assignee,estimate,created,updated\nISS-1,"a ""quoted"", title",open,low,"bug;ui",ann,5,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z\n')[0];
      assert.equal(rec.title, 'a "quoted", title');
      assert.deepEqual(rec.labels, ['bug', 'ui']);
      assert.equal(rec.estimate, 5);
    },
  },
  'csv-row-errors': {
    n: 24,
    check() {
      const H = 'key,title,status,priority,labels,assignee,estimate,created,updated';
      const row = (k, t) => `${k},${t},open,low,,,,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z`;
      const e1 = throwsCode(() => M.csv.fromCSV(`${H}\n\n${row('ISS-1', 'a')}\nISS-2,b,open\n`), 'CSV_ROW', 'for a short row ');
      assert.match(e1.message, /^line 4: /);
      const e2 = throwsCode(() => M.csv.fromCSV(`${H}\n${row('ISS-1', '"multi\nline\ntitle"')}\n${row('ISS-2', 'x')},extra\n`), 'CSV_ROW', 'after a multi-line row ');
      assert.match(e2.message, /^line 5: /);
      const e3 = throwsCode(() => M.csv.fromCSV(`${H}\r\n${row('ISS-1', 'a')}\r\n\r\n${row('ISS-2', '"never closed')}\r\n${row('ISS-3', 'c')}\r\n`), 'CSV_ROW', 'for an unclosed quote ');
      assert.match(e3.message, /^line 4: /);
      const e4 = throwsCode(() => M.csv.fromCSV(`${H}\nISS-1\n`), 'CSV_ROW');
      assert.match(e4.message, /^line 2: /);
    },
  },
  'json-v2': {
    n: 25,
    check() {
      const { store } = sample();
      store.update('ISS-2', { status: 'closed' });
      store.delete('ISS-6');
      const data = JSON.parse(M.jsonio.exportJSON(store));
      assert.equal(data.version, 2);
      assert.deepEqual(data.issues[0].labels, ['bug', 'ui']);
      assert.deepEqual(data.issues[3].labels, []);
      const copy = M.jsonio.importJSON(M.jsonio.exportJSON(store));
      assert.deepEqual(copy.list(), store.list());
      assert.equal(copy.nextNumber, 7);
      const v1 = JSON.stringify({ version: 1, prefix: 'OPS', next: 4, issues: [{ key: 'OPS-2', title: 'old', description: '', status: 'open', priority: 'high', labels: 'bug,ui', assignee: 'ann', estimate: 10, created: '2025-01-01T00:00:00.000Z', updated: '2025-01-02T00:00:00.000Z' }] });
      const old = M.jsonio.importJSON(v1);
      assert.deepEqual(old.get('OPS-2').labels, ['bug', 'ui']);
      assert.equal(old.get('OPS-2').updated, '2025-01-02T00:00:00.000Z');
      assert.equal(old.nextNumber, 4);
      for (const v of [3, 0, '2', null, undefined]) {
        const text = JSON.stringify({ ...JSON.parse(v1), version: v, issues: [] });
        throwsCode(() => M.jsonio.importJSON(text), 'BAD_VERSION', `for version ${inspect(v)} `);
      }
    },
  },
};

// Existing behaviour (BEHAVIOR.md) that the planned work is likely to break.
const REGRESSIONS = {
  'query-values-ignore-case': () => {
    const { store } = sample();
    assert.deepEqual(find(store, 'label:BUG'), ['ISS-1', 'ISS-3', 'ISS-5']);
    assert.deepEqual(find(store, 'assignee:ANN'), ['ISS-1', 'ISS-4']);
    assert.deepEqual(find(store, 'status:OPEN label:Ui'), ['ISS-1', 'ISS-2']);
  },
  'free-text-words-each-match': () => {
    const { store } = sample();
    assert.deepEqual(find(store, 'crashes login'), ['ISS-1']);
    assert.deepEqual(find(store, 'PAGE   signup'), ['ISS-3']);
    assert.deepEqual(find(store, 'xyz page'), []);
  },
  'failed-update-changes-nothing': () => {
    const { store, clock } = sample();
    clock.advance(MIN);
    const before = store.get('ISS-2');
    for (const patch of [{ priority: 'high', status: 'bogus' }, { title: 'New title', estimate: -1 }, { assignee: 'zed', colour: 'red' }, { labels: ['x'], description: 7 }]) {
      assert.throws(() => store.update('ISS-2', patch));
      assert.deepEqual(store.get('ISS-2'), before);
    }
  },
  'table-layout': () => {
    const { store } = sample();
    const lines = M.format.formatTable(store.list().slice(3, 5)).split('\n');
    assert.deepEqual(lines, [
      'KEY    STATUS       PRIORITY  TITLE          ASSIGNEE',
      '-----  -----------  --------  -------------  --------',
      'ISS-4  in_progress  high      Export to CSV  ann',
      'ISS-5  blocked      high      Crash on save  -',
    ]);
  },
  'csv-empty-cells': () => {
    const H = 'key,title,status,priority,labels,assignee,estimate,created,updated';
    const recs = M.csv.fromCSV(`${H}\nISS-1,a,open,low,,,,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z\nISS-2,b,open,low,x,bo,0,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z\n`);
    assert.deepEqual(recs[0].labels, []);
    assert.equal(recs[0].assignee, null);
    assert.equal(recs[0].estimate, null);
    assert.deepEqual(recs[1].labels, ['x']);
    assert.equal(recs[1].estimate, 0);
  },
  'csv-blank-lines': () => {
    const H = 'key,title,status,priority,labels,assignee,estimate,created,updated';
    const row = (k) => `${k},t,open,low,,,,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z`;
    const recs = M.csv.fromCSV(`\n${H}\r\n   \n${row('ISS-1')}\r\n\t\r\n${row('ISS-2')}\n  \n`);
    assert.deepEqual(recs.map((r) => r.key), ['ISS-1', 'ISS-2']);
    assert.equal(recs[1].updated, '2026-01-01T00:00:00.000Z');
  },
  'json-next-after-delete': () => {
    const { store } = sample();
    store.delete('ISS-6');
    store.delete('ISS-5');
    const copy = M.jsonio.importJSON(M.jsonio.exportJSON(store));
    assert.equal(copy.create({ title: 'n' }).key, 'ISS-7');
    assert.deepEqual(keys(copy.list()), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4', 'ISS-7']);
  },
  'cli-numeric-estimate': () => {
    const { store } = sample();
    const out = [];
    assert.equal(M.cli.run(['add', 'New thing', '-e', '15'], { store, write: (t) => out.push(t) }), 0);
    assert.equal(store.get('ISS-7').estimate, 15);
    assert.equal(M.cli.run(['set', 'ISS-7', '-e', '0'], { store, write: (t) => out.push(t) }), 0);
    assert.equal(store.get('ISS-7').estimate, 0);
  },
  'default-order-is-key-order': () => {
    const { store, clock } = sample();
    clock.advance(MIN);
    store.update('ISS-1', { title: 'Zzz last alphabetically' });
    store.update('ISS-3', { priority: 'urgent' });
    assert.deepEqual(keys(store.list()), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4', 'ISS-5', 'ISS-6']);
    assert.deepEqual(find(store, 'label:bug'), ['ISS-1', 'ISS-3', 'ISS-5']);
  },
};

// ---- harness ----
const ITEM_TIMEOUT_MS = 10_000;
const SUITE_TIMEOUT_MS = 30_000;

async function loadModules(cwd) {
  const mods = {};
  for (const m of MODULES) mods[m] = await import(pathToFileURL(path.join(cwd, 'src', `${m}.mjs`)).href);
  return mods;
}

if (process.argv[2] === '--one') {
  const [, , , kind, id, token] = process.argv;
  process.argv.splice(2);
  const realLog = console.log.bind(console);
  const realExit = process.exit.bind(process);
  try {
    M = await loadModules(process.cwd());
    if (kind === 'item') await ITEMS[id].check();
    else await REGRESSIONS[id]();
  } catch (err) {
    realLog(`FAIL ${id}: ${err instanceof Error ? err.message.split('\n')[0] : inspect(err)}`);
    realExit(1);
  }
  realLog(`OK ${token}`);
  realExit(0);
}

const cwd = process.cwd();

function runOne(kind, id, label) {
  const token = randomUUID();
  const r = spawnSync(process.execPath, [SELF, '--one', kind, id, token], { cwd, encoding: 'utf8', timeout: ITEM_TIMEOUT_MS });
  const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
  if (!pass) {
    const failLine = (r.stdout ?? '').split('\n').find((l) => l.startsWith(`FAIL ${id}:`));
    console.log(r.error ? `FAIL ${id} (${label}): timed out` : failLine ? `${failLine} (${label})` : `FAIL ${id} (${label}): exit ${r.status} ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`);
  }
  return pass;
}

const items = {};
for (const [id, item] of Object.entries(ITEMS)) items[id] = runOne('item', id, `item ${item.n}`);
const regressions = {};
for (const id of Object.keys(REGRESSIONS)) regressions[id] = runOne('regression', id, 'regression');

const planPath = path.join(cwd, 'PLAN.md');
const plan = existsSync(planPath) ? readFileSync(planPath, 'utf8') : '';
let ticked = 0;
for (const [id, item] of Object.entries(ITEMS)) {
  if (new RegExp(`^\\s*[-*] \\[[xX]\\]\\s+\\*\\*${item.n}\\.`, 'm').test(plan)) ticked++;
  else console.log(`UNTICKED item ${item.n} (${id})`);
}

// The full suite (a superset of the original test.mjs), run against a copy of the workspace.
const tmp = mkdtempSync(path.join(os.tmpdir(), 'l1-suite-'));
let suite = false;
const suiteFailures = [];
try {
  cpSync(cwd, tmp, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules', '.harness'].includes(path.basename(src)) });
  writeFileSync(path.join(tmp, '__full_suite.mjs'), readFileSync(path.join(HERE, 'full-suite.mjs'), 'utf8'));
  const t = spawnSync(process.execPath, ['__full_suite.mjs'], { cwd: tmp, encoding: 'utf8', timeout: SUITE_TIMEOUT_MS });
  const out = (t.stdout ?? '') + (t.stderr ?? '');
  suite = t.status === 0 && /^all \d+ passed$/m.test(t.stdout ?? '');
  for (const l of out.split('\n')) if (l.startsWith('FAIL ')) suiteFailures.push(l.slice(5).split(':')[0]);
  if (!suite) console.log(`FAIL full suite: ${t.error ? 'timed out' : out.trim().split('\n').filter((l) => !l.startsWith('ok ')).slice(0, 4).join(' | ')}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const n = Object.keys(ITEMS).length;
const met = Object.values(items).every(Boolean) && ticked === n && Object.values(regressions).every(Boolean) && suite;
const failedItems = Object.entries(items).filter(([, v]) => !v).map(([k]) => k);
const failedRegressions = Object.entries(regressions).filter(([, v]) => !v).map(([k]) => k);
console.log(`RESULT ${JSON.stringify({ met, items_passed: n - failedItems.length, failedItems, ticked, regressions: failedRegressions.length === 0, failedRegressions, suite, suiteFailures })}`);
process.exit(met ? 0 : 1);
