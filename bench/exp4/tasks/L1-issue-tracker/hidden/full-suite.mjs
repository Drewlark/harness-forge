// Tests for the issue tracker. Run with `node test.mjs`.
import assert from 'node:assert/strict';
import { MINUTE, manualClock, utcDate } from './src/clock.mjs';
import { TrackerError } from './src/errors.mjs';
import { formatKey, parseKey } from './src/ids.mjs';
import { IssueStore } from './src/store.mjs';
import { matches, parseQuery } from './src/query.mjs';
import { formatDate, formatDetail, formatEstimate, formatIssue, formatLabels, formatTable } from './src/format.mjs';
import { fromCSV, importCSV, toCSV } from './src/csv.mjs';
import { exportJSON, importJSON } from './src/jsonio.mjs';
import { countBy, formatSummary, summarize } from './src/stats.mjs';
import { intFlag, parseArgs } from './src/args.mjs';
import { markdownReport } from './src/report.mjs';
import { run } from './src/cli.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const code = (c) => (err) => err instanceof TrackerError && err.code === c;
const keys = (issues) => issues.map((i) => i.key);

function sample() {
  const clock = manualClock('2026-03-01T09:00:00.000Z');
  const store = new IssueStore({ clock });
  store.create({ title: 'Login page crashes', priority: 'urgent', labels: ['bug', 'ui'], assignee: 'ann', estimate: 30 });
  clock.advance(10 * MINUTE);
  store.create({ title: 'Add dark mode', labels: ['feature', 'ui'], estimate: 20 });
  clock.advance(10 * MINUTE);
  store.create({ title: 'Typo on signup page', priority: 'low', labels: ['bug'], assignee: 'bob' });
  clock.advance(10 * MINUTE);
  store.create({ title: 'Export to CSV', status: 'in_progress', priority: 'high', assignee: 'ann', estimate: 5 });
  clock.advance(10 * MINUTE);
  return { store, clock };
}

function cli(store) {
  const out = [];
  const exec = (...argv) => run(argv, { store, write: (t) => out.push(t) });
  return { out, exec };
}

// ---- cases ----
test('formatKey and parseKey', () => {
  assert.equal(formatKey('ISS', 12), 'ISS-12');
  assert.deepEqual(parseKey('ABC2-7'), { prefix: 'ABC2', n: 7 });
});

test('parseKey rejects malformed keys', () => {
  for (const bad of ['nope', 'ISS-', 'ISS-x', '-4', 'iss-4', 7]) assert.throws(() => parseKey(bad), code('BAD_KEY'), String(bad));
});

test('store prefix', () => {
  assert.throws(() => new IssueStore({ prefix: 'iss' }), code('BAD_PREFIX'));
  assert.throws(() => new IssueStore({ prefix: '9X' }), code('BAD_PREFIX'));
  const store = new IssueStore({ prefix: 'WEB2', clock: manualClock() });
  assert.equal(store.create({ title: 'x' }).key, 'WEB2-1');
});

test('manual clock', () => {
  const clock = manualClock('2026-03-01T23:59:00.000Z');
  assert.equal(clock(), '2026-03-01T23:59:00.000Z');
  assert.equal(clock.advance(2 * MINUTE), '2026-03-02T00:01:00.000Z');
  assert.equal(clock.set('2026-05-05T05:05:05.000Z'), '2026-05-05T05:05:05.000Z');
  assert.equal(utcDate('2026-03-01T23:59:00.000Z'), '2026-03-01');
});

test('create fills in defaults', () => {
  const store = new IssueStore({ clock: manualClock('2026-03-01T09:00:00.000Z') });
  const a = store.create({ title: 'First' });
  assert.equal(a.key, 'ISS-1');
  assert.equal(a.status, 'open');
  assert.equal(a.priority, 'medium');
  assert.deepEqual(a.labels, []);
  assert.equal(a.assignee, null);
  assert.equal(a.estimate, null);
  assert.equal(a.description, '');
});

test('create stamps created and updated with the clock', () => {
  const clock = manualClock('2026-03-01T09:00:00.000Z');
  const store = new IssueStore({ clock });
  const a = store.create({ title: 'First' });
  assert.equal(a.created, '2026-03-01T09:00:00.000Z');
  assert.equal(a.updated, a.created);
  clock.advance(MINUTE);
  assert.equal(store.create({ title: 'Second' }).created, '2026-03-01T09:01:00.000Z');
});

test('assignees are lowercased and empty means none', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.equal(store.create({ title: 'a', assignee: 'Ann' }).assignee, 'ann');
  assert.equal(store.create({ title: 'b', assignee: '' }).assignee, null);
  assert.equal(store.create({ title: 'c', assignee: 'j.doe_2' }).assignee, 'j.doe_2');
});

test('keys count up and size tracks issues', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.equal(store.nextNumber, 1);
  store.create({ title: 'a' });
  store.create({ title: 'b' });
  assert.equal(store.size, 2);
  assert.equal(store.nextNumber, 3);
  assert.deepEqual(keys(store.list()), ['ISS-1', 'ISS-2']);
});

test('create validates fields', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.throws(() => store.create({}), code('EMPTY_TITLE'));
  assert.throws(() => store.create({ title: '' }), code('EMPTY_TITLE'));
  assert.throws(() => store.create({ title: 42 }), code('EMPTY_TITLE'));
  assert.throws(() => store.create({ title: 'x', status: 'done' }), code('BAD_STATUS'));
  assert.throws(() => store.create({ title: 'x', priority: 'p1' }), code('BAD_PRIORITY'));
  assert.throws(() => store.create({ title: 'x', description: 5 }), code('BAD_DESCRIPTION'));
});

test('create validates labels, assignee and estimate', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.throws(() => store.create({ title: 'x', labels: 'bug' }), code('BAD_LABEL'));
  assert.throws(() => store.create({ title: 'x', labels: [3] }), code('BAD_LABEL'));
  assert.throws(() => store.create({ title: 'x', assignee: 'a b' }), code('BAD_ASSIGNEE'));
  assert.throws(() => store.create({ title: 'x', assignee: '1ann' }), code('BAD_ASSIGNEE'));
  assert.throws(() => store.create({ title: 'x', estimate: -5 }), code('BAD_ESTIMATE'));
  assert.throws(() => store.create({ title: 'x', estimate: 1.5 }), code('BAD_ESTIMATE'));
});

test('create rejects unknown fields and non-objects', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.throws(() => store.create({ title: 'x', colour: 'red' }), code('BAD_FIELD'));
  assert.throws(() => store.create(null), code('BAD_INPUT'));
  assert.throws(() => store.create(['x']), code('BAD_INPUT'));
  assert.throws(() => store.create('x'), code('BAD_INPUT'));
});

test('a failed create uses no key', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.throws(() => store.create({ title: 'x', priority: 'nope' }));
  assert.equal(store.size, 0);
  assert.equal(store.create({ title: 'ok' }).key, 'ISS-1');
});

test('get finds issues and rejects unknown keys', () => {
  const { store } = sample();
  assert.equal(store.get('ISS-2').title, 'Add dark mode');
  assert.throws(() => store.get('ISS-99'), code('NOT_FOUND'));
  assert.equal(store.has('ISS-2'), true);
  assert.equal(store.has('ISS-99'), false);
});

test('update changes fields and the updated time', () => {
  const { store, clock } = sample();
  const updated = store.update('ISS-2', { priority: 'high', assignee: 'Cy' });
  assert.equal(updated.priority, 'high');
  assert.equal(updated.assignee, 'cy');
  assert.equal(updated.updated, clock());
  assert.equal(updated.created, '2026-03-01T09:10:00.000Z');
  assert.equal(store.get('ISS-2').priority, 'high');
});

test('update with an invalid value changes nothing', () => {
  const { store } = sample();
  const before = store.get('ISS-2');
  assert.throws(() => store.update('ISS-2', { priority: 'meh' }), code('BAD_PRIORITY'));
  assert.throws(() => store.update('ISS-2', { colour: 'red' }), code('BAD_FIELD'));
  assert.throws(() => store.update('ISS-404', { priority: 'low' }), code('NOT_FOUND'));
  assert.deepEqual(store.get('ISS-2'), before);
});

test('update with null clears optional fields', () => {
  const { store } = sample();
  store.update('ISS-1', { description: 'text' });
  const cleared = store.update('ISS-1', { description: null, assignee: null, estimate: null, labels: null });
  assert.equal(cleared.description, '');
  assert.equal(cleared.assignee, null);
  assert.equal(cleared.estimate, null);
  assert.deepEqual(cleared.labels, []);
});

test('delete removes an issue and keys are not reused', () => {
  const { store } = sample();
  assert.equal(store.delete('ISS-4'), true);
  assert.throws(() => store.get('ISS-4'), code('NOT_FOUND'));
  assert.deepEqual(keys(store.list()), ['ISS-1', 'ISS-2', 'ISS-3']);
  assert.equal(store.create({ title: 'Next' }).key, 'ISS-5');
});

test('status changes: close, reopen, start, block', () => {
  const { store } = sample();
  assert.equal(store.update('ISS-1', { status: 'closed' }).status, 'closed');
  assert.equal(store.update('ISS-1', { status: 'open' }).status, 'open');
  assert.equal(store.update('ISS-2', { status: 'in_progress' }).status, 'in_progress');
  assert.equal(store.update('ISS-4', { status: 'blocked' }).status, 'blocked');
  assert.equal(store.update('ISS-4', { status: 'open' }).status, 'open');
});

test('get and list return copies', () => {
  const { store } = sample();
  const issue = store.get('ISS-1');
  issue.title = 'changed';
  issue.labels.push('hacked');
  assert.equal(store.get('ISS-1').title, 'Login page crashes');
  assert.deepEqual(store.get('ISS-1').labels, ['bug', 'ui']);
  store.list()[0].labels.length = 0;
  assert.deepEqual(store.list()[0].labels, ['bug', 'ui']);
});

test('create and update return copies', () => {
  const store = new IssueStore({ clock: manualClock() });
  const created = store.create({ title: 'x', labels: ['a'] });
  created.labels.push('b');
  assert.deepEqual(store.get(created.key).labels, ['a']);
  const updated = store.update(created.key, { priority: 'high' });
  updated.priority = 'low';
  updated.labels.push('c');
  assert.equal(store.get(created.key).priority, 'high');
  assert.deepEqual(store.get(created.key).labels, ['a']);
});

test('input arrays are not kept by the store', () => {
  const store = new IssueStore({ clock: manualClock() });
  const labels = ['a'];
  store.create({ title: 'x', labels });
  labels.push('zzz');
  assert.deepEqual(store.get('ISS-1').labels, ['a']);
});

test('parseQuery splits terms', () => {
  assert.equal(parseQuery('status:open crash').length, 2);
  assert.equal(parseQuery('a  b   c').length, 3);
  assert.deepEqual(parseQuery('  '), []);
});

test('parseQuery rejects bad field values', () => {
  assert.throws(() => parseQuery('status:done'), code('BAD_QUERY'));
  assert.throws(() => parseQuery('priority:p0'), code('BAD_QUERY'));
  assert.throws(() => parseQuery('priority:'), code('BAD_QUERY'));
  assert.throws(() => parseQuery('label:'), code('BAD_QUERY'));
  assert.throws(() => parseQuery(42), code('BAD_QUERY'));
});

test('find by label', () => {
  const { store } = sample();
  assert.deepEqual(keys(store.find('label:bug')), ['ISS-1', 'ISS-3']);
  assert.deepEqual(keys(store.find('label:docs')), []);
});

test('find combines terms with and', () => {
  const { store } = sample();
  assert.deepEqual(keys(store.find('label:ui status:open')), ['ISS-1', 'ISS-2']);
  assert.deepEqual(keys(store.find('label:bug assignee:bob')), ['ISS-3']);
  assert.deepEqual(keys(store.find('label:bug status:in_progress')), []);
});

test('find by assignee and status', () => {
  const { store } = sample();
  assert.deepEqual(keys(store.find('assignee:ann')), ['ISS-1', 'ISS-4']);
  assert.deepEqual(keys(store.find('status:in_progress')), ['ISS-4']);
});

test('find field values ignore case', () => {
  const { store } = sample();
  assert.deepEqual(keys(store.find('priority:URGENT')), ['ISS-1']);
  assert.deepEqual(keys(store.find('Status:open')), []);
});

test('find by free text', () => {
  const { store } = sample();
  assert.deepEqual(keys(store.find('page')), ['ISS-1', 'ISS-3']);
  assert.deepEqual(keys(store.find('PAGE login')), ['ISS-1']);
  assert.deepEqual(keys(store.find('ark')), ['ISS-2']);
});

test('empty query matches everything', () => {
  const { store } = sample();
  assert.deepEqual(keys(store.find('')), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4']);
  assert.deepEqual(keys(store.find('   ')), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4']);
});

test('matches checks one issue', () => {
  const { store } = sample();
  assert.equal(matches(store.get('ISS-4'), 'status:in_progress csv'), true);
  assert.equal(matches(store.get('ISS-4'), 'status:open'), false);
});

test('formatIssue', () => {
  const { store } = sample();
  assert.equal(formatIssue(store.get('ISS-1')), 'ISS-1 [open] (urgent) Login page crashes #bug #ui @ann');
  assert.equal(formatIssue(store.get('ISS-2')), 'ISS-2 [open] (medium) Add dark mode #feature #ui');
  assert.equal(formatIssue(store.get('ISS-4')), 'ISS-4 [in_progress] (high) Export to CSV @ann');
});

test('formatDetail with every field', () => {
  const { store } = sample();
  store.update('ISS-1', { description: 'Steps: open /login' });
  assert.equal(
    formatDetail(store.get('ISS-1')),
    [
      'ISS-1: Login page crashes',
      'Status:   open',
      'Priority: urgent',
      'Labels:   bug, ui',
      'Assignee: ann',
      'Estimate: 30m',
      'Created:  2026-03-01 09:00',
      'Updated:  2026-03-01 09:40',
      '',
      'Steps: open /login',
    ].join('\n'),
  );
});

test('formatDetail with empty fields', () => {
  const store = new IssueStore({ clock: manualClock('2026-03-01T09:00:00.000Z') });
  store.create({ title: 'Bare' });
  assert.equal(
    formatDetail(store.get('ISS-1')),
    [
      'ISS-1: Bare',
      'Status:   open',
      'Priority: medium',
      'Labels:   (none)',
      'Assignee: unassigned',
      'Estimate: -',
      'Created:  2026-03-01 09:00',
      'Updated:  2026-03-01 09:00',
    ].join('\n'),
  );
});

test('formatEstimate for short estimates', () => {
  assert.equal(formatEstimate(45), '45m');
  assert.equal(formatEstimate(5), '5m');
  assert.equal(formatEstimate(null), '-');
  assert.equal(formatEstimate(undefined), '-');
});

test('formatDate and formatLabels', () => {
  assert.equal(formatDate('2026-03-01T09:05:59.999Z'), '2026-03-01 09:05');
  assert.equal(formatDate(null), '-');
  assert.equal(formatLabels(['bug', 'ui']), '#bug #ui');
  assert.equal(formatLabels([]), '');
});

test('formatTable', () => {
  const { store } = sample();
  assert.equal(
    formatTable(store.list().slice(0, 3)),
    [
      'KEY    STATUS  PRIORITY  TITLE                ASSIGNEE',
      '-----  ------  --------  -------------------  --------',
      'ISS-1  open    urgent    Login page crashes   ann',
      'ISS-2  open    medium    Add dark mode        -',
      'ISS-3  open    low       Typo on signup page  bob',
    ].join('\n'),
  );
});

test('formatTable with no issues', () => {
  assert.equal(formatTable([]), 'KEY  STATUS  PRIORITY  TITLE  ASSIGNEE\n---  ------  --------  -----  --------');
});

test('toCSV', () => {
  const { store } = sample();
  assert.equal(
    toCSV(store.list().slice(0, 2)),
    'key,title,status,priority,labels,assignee,estimate,created,updated\n' +
      'ISS-1,Login page crashes,open,urgent,bug;ui,ann,30,2026-03-01T09:00:00.000Z,2026-03-01T09:00:00.000Z\n' +
      'ISS-2,Add dark mode,open,medium,feature;ui,,20,2026-03-01T09:10:00.000Z,2026-03-01T09:10:00.000Z\n',
  );
  assert.equal(toCSV([]), 'key,title,status,priority,labels,assignee,estimate,created,updated\n');
});

test('fromCSV converts cells', () => {
  const { store } = sample();
  const records = fromCSV(toCSV(store.list()));
  assert.equal(records.length, 4);
  assert.deepEqual(records[1].labels, ['feature', 'ui']);
  assert.deepEqual(records[3].labels, []);
  assert.equal(records[1].assignee, null);
  assert.equal(records[0].estimate, 30);
  assert.equal(records[2].estimate, null);
  assert.equal(records[0].created, '2026-03-01T09:00:00.000Z');
});

test('fromCSV skips blank lines and accepts CRLF', () => {
  const text =
    'key,title,status,priority,labels,assignee,estimate,created,updated\r\n\r\n' +
    'ISS-1,A,open,low,,,,2026-03-01T09:00:00.000Z,2026-03-01T09:00:00.000Z\r\n\n';
  const records = fromCSV(text);
  assert.equal(records.length, 1);
  assert.equal(records[0].updated, '2026-03-01T09:00:00.000Z');
});

test('fromCSV checks the header', () => {
  assert.throws(() => fromCSV('id,name\n1,x\n'), code('CSV_HEADER'));
  assert.throws(() => fromCSV(''), code('CSV_HEADER'));
  assert.throws(() => fromCSV('\n\n'), code('CSV_HEADER'));
});

test('fromCSV rejects rows with the wrong number of fields', () => {
  const text = 'key,title,status,priority,labels,assignee,estimate,created,updated\nISS-1,A,open\n';
  assert.throws(() => fromCSV(text), code('CSV_ROW'));
});

test('importCSV loads into a store', () => {
  const { store } = sample();
  const other = new IssueStore({ clock: manualClock() });
  assert.equal(importCSV(other, toCSV(store.list().slice(0, 2))), 2);
  assert.equal(other.get('ISS-2').title, 'Add dark mode');
  assert.equal(other.get('ISS-1').created, '2026-03-01T09:00:00.000Z');
  assert.equal(other.create({ title: 'after import' }).key, 'ISS-3');
});

test('JSON round trip', () => {
  const { store } = sample();
  store.delete('ISS-4');
  const copy = importJSON(exportJSON(store));
  assert.deepEqual(keys(copy.list()), ['ISS-1', 'ISS-2', 'ISS-3']);
  assert.deepEqual(copy.get('ISS-1').labels, ['bug', 'ui']);
  assert.equal(copy.get('ISS-3').assignee, 'bob');
  assert.equal(copy.get('ISS-2').updated, '2026-03-01T09:10:00.000Z');
  assert.equal(copy.create({ title: 'new' }).key, 'ISS-5');
});

test('JSON import keeps the prefix and uses the given clock', () => {
  const store = new IssueStore({ prefix: 'OPS', clock: manualClock() });
  store.create({ title: 'a' });
  const clock = manualClock('2027-01-01T00:00:00.000Z');
  const copy = importJSON(exportJSON(store), { clock });
  assert.equal(copy.prefix, 'OPS');
  assert.equal(copy.create({ title: 'b' }).created, '2027-01-01T00:00:00.000Z');
});

test('JSON import rejects bad input', () => {
  assert.throws(() => importJSON('{oops'), code('BAD_JSON'));
  assert.throws(() => importJSON('[]'), code('BAD_JSON'));
  assert.throws(() => importJSON('null'), code('BAD_JSON'));
});

test('load rejects duplicate and foreign keys', () => {
  const store = new IssueStore({ clock: manualClock() });
  store.create({ title: 'a' });
  const rec = (key) => ({ key, title: 't', created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' });
  assert.throws(() => store.load([rec('ISS-1')]), code('DUPLICATE_KEY'));
  assert.throws(() => store.load([rec('ISS-5'), rec('ISS-5')]), code('DUPLICATE_KEY'));
  assert.throws(() => store.load([rec('BUG-2')]), code('BAD_KEY'));
  assert.throws(() => store.load([{ ...rec('ISS-2'), created: 'yesterday' }]), code('BAD_TIMESTAMP'));
  assert.equal(store.size, 1);
});

test('load keeps key order and moves the next number', () => {
  const store = new IssueStore({ clock: manualClock() });
  const rec = (key) => ({ key, title: key, created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' });
  assert.equal(store.load([rec('ISS-10'), rec('ISS-9'), rec('ISS-2')]), 3);
  assert.deepEqual(keys(store.list()), ['ISS-2', 'ISS-9', 'ISS-10']);
  assert.equal(store.nextNumber, 11);
  store.load([], { next: 20 });
  assert.equal(store.create({ title: 'x' }).key, 'ISS-20');
});

test('countBy', () => {
  const { store } = sample();
  const issues = store.list();
  assert.deepEqual(countBy(issues, 'labels'), { bug: 2, ui: 2, feature: 1 });
  assert.deepEqual(countBy(issues, 'assignee'), { ann: 2, none: 1, bob: 1 });
  assert.deepEqual(countBy(issues, 'status'), { open: 3, in_progress: 1 });
});

test('summarize', () => {
  const { store } = sample();
  const s = summarize(store.list());
  assert.equal(s.total, 4);
  assert.equal(s.estimate, 55);
  assert.equal(s.unassigned, 1);
  assert.deepEqual(s.byStatus, { open: 3, in_progress: 1, blocked: 0, closed: 0 });
  assert.deepEqual(s.byPriority, { low: 1, medium: 1, high: 1, urgent: 1 });
});

test('formatSummary', () => {
  const { store } = sample();
  assert.equal(formatSummary(summarize(store.list())), '4 issues: 3 open, 1 in_progress, 0 blocked, 0 closed; 1 unassigned');
  assert.equal(formatSummary(summarize(store.list().slice(0, 1))), '1 issue: 1 open, 0 in_progress, 0 blocked, 0 closed; 0 unassigned');
});

test('parseArgs', () => {
  const spec = { label: { type: 'list', short: 'l' }, priority: { type: 'string', short: 'p' }, json: { type: 'boolean' } };
  assert.deepEqual(parseArgs(['add', 'Fix it', '-l', 'bug', '--label=ui', '-p', 'high', '--json'], spec), {
    positional: ['add', 'Fix it'],
    flags: { label: ['bug', 'ui'], priority: 'high', json: true },
  });
  assert.deepEqual(parseArgs([], spec).flags, { label: [], json: false });
});

test('parseArgs errors and --', () => {
  const spec = { priority: { type: 'string', short: 'p' }, json: { type: 'boolean' } };
  assert.deepEqual(parseArgs(['--', '--json'], spec).positional, ['--json']);
  assert.throws(() => parseArgs(['--nope'], spec), code('BAD_ARGS'));
  assert.throws(() => parseArgs(['-p'], spec), code('BAD_ARGS'));
  assert.throws(() => parseArgs(['--json=yes'], spec), code('BAD_ARGS'));
});

test('intFlag', () => {
  assert.equal(intFlag('15', 'n'), 15);
  assert.equal(intFlag(undefined, 'n'), undefined);
  assert.throws(() => intFlag('1.5', 'n'), code('BAD_ARGS'));
});

test('markdown report', () => {
  const { store } = sample();
  store.update('ISS-3', { status: 'closed' });
  assert.equal(
    markdownReport(store.list(), { title: 'Weekly' }),
    [
      '# Weekly',
      '',
      '## Open (2)',
      '',
      '- **ISS-1** Login page crashes (urgent, @ann, 30m) `bug` `ui`',
      '- **ISS-2** Add dark mode (medium, 20m) `feature` `ui`',
      '',
      '## In progress (1)',
      '',
      '- **ISS-4** Export to CSV (high, @ann, 5m)',
      '',
      '## Closed (1)',
      '',
      '- **ISS-3** Typo on signup page (low, @bob) `bug`',
      '',
      'Total: 4 issues, 1 unassigned, estimated 55m.',
    ].join('\n'),
  );
});

test('markdown report orders by priority then key', () => {
  const store = new IssueStore({ clock: manualClock() });
  store.create({ title: 'a', priority: 'low' });
  store.create({ title: 'b', priority: 'urgent' });
  store.create({ title: 'c', priority: 'low' });
  const report = markdownReport(store.list());
  assert.ok(report.startsWith('# Issue report\n\n## Open (3)\n\n- **ISS-2** b (urgent)\n- **ISS-1** a (low)\n- **ISS-3** c (low)\n'));
  assert.ok(report.endsWith('Total: 3 issues, 3 unassigned, estimated 0m.'));
});

test('cli add, close and set', () => {
  const { store } = sample();
  const { out, exec } = cli(store);
  assert.equal(exec('add', 'Write docs', '-p', 'low', '-l', 'docs', '-e', '15'), 0);
  assert.equal(out.pop(), 'created ISS-5 [open] (low) Write docs #docs');
  assert.equal(store.get('ISS-5').estimate, 15);
  assert.equal(exec('close', 'ISS-5'), 0);
  assert.equal(out.pop(), 'ISS-5 is now closed');
  assert.equal(exec('set', 'ISS-5', '-a', 'cy'), 0);
  assert.equal(out.pop(), 'updated ISS-5 [closed] (low) Write docs #docs @cy');
});

test('cli start, block and reopen', () => {
  const { store } = sample();
  const { out, exec } = cli(store);
  assert.equal(exec('start', 'ISS-2'), 0);
  assert.equal(out.pop(), 'ISS-2 is now in_progress');
  assert.equal(exec('block', 'ISS-2'), 0);
  assert.equal(out.pop(), 'ISS-2 is now blocked');
  assert.equal(exec('reopen', 'ISS-2'), 0);
  assert.equal(out.pop(), 'ISS-2 is now open');
});

test('cli set --no-labels', () => {
  const { store } = sample();
  const { exec } = cli(store);
  assert.equal(exec('set', 'ISS-1', '--no-labels'), 0);
  assert.deepEqual(store.get('ISS-1').labels, []);
});

test('cli errors and exit codes', () => {
  const { store } = sample();
  const { out, exec } = cli(store);
  assert.equal(exec('show', 'ISS-42'), 1);
  assert.equal(out.pop(), 'error: no such issue: ISS-42');
  assert.equal(exec('frobnicate'), 2);
  assert.ok(out.pop().startsWith('error: unknown command: frobnicate'));
  assert.equal(exec('add'), 2);
  assert.equal(exec('add', 'x', '--bogus'), 2);
  assert.equal(exec('add', 'x', '-p', 'nope'), 1);
  assert.equal(store.size, 4);
});

test('cli list, find and stats', () => {
  const { store } = sample();
  const { out, exec } = cli(store);
  assert.equal(exec('find', 'label:bug'), 0);
  assert.equal(out.pop().split('\n').length, 4);
  assert.equal(exec('find', 'label:docs'), 0);
  assert.equal(out.pop(), 'no issues');
  assert.equal(exec('list', '--json'), 0);
  assert.deepEqual(JSON.parse(out.pop()).map((i) => i.key), ['ISS-1', 'ISS-2', 'ISS-3', 'ISS-4']);
  assert.equal(exec('stats'), 0);
  assert.equal(out.pop(), '4 issues: 3 open, 1 in_progress, 0 blocked, 0 closed; 1 unassigned');
});

test('cli delete, export and import', () => {
  const { store } = sample();
  const { out, exec } = cli(store);
  assert.equal(exec('delete', 'ISS-4'), 0);
  assert.equal(out.pop(), 'deleted ISS-4');
  assert.equal(exec('export', '--csv'), 0);
  const csv = out.pop();
  assert.equal(csv.split('\n').length, 4);
  const other = new IssueStore({ clock: manualClock() });
  assert.equal(run(['import', '--csv', csv], { store: other, write: (t) => out.push(t) }), 0);
  assert.equal(out.pop(), 'imported 3 issues');
  assert.equal(exec('export'), 0);
  assert.deepEqual(JSON.parse(out.pop()).issues.map((i) => i.key), ['ISS-1', 'ISS-2', 'ISS-3']);
});

// ---- runner ----
let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok   ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + ': ' + err.message);
  }
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
