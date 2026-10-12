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

test('formatKey and parseKey', () => {
  assert.equal(formatKey('ISS', 12), 'ISS-12');
  assert.deepEqual(parseKey('ABC2-7'), { prefix: 'ABC2', n: 7 });
});

test('parseKey rejects malformed keys', () => {
  for (const bad of ['nope', 'ISS-', 'ISS-x', '-4', 'iss-4', 7]) assert.throws(() => parseKey(bad), code('BAD_KEY'), String(bad));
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

test('keys count up and size tracks issues', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.equal(store.nextNumber, 1);
  store.create({ title: 'a' });
  store.create({ title: 'b' });
  assert.equal(store.size, 2);
  assert.equal(store.nextNumber, 3);
  assert.deepEqual(keys(store.list()), ['ISS-1', 'ISS-2']);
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

test('a failed create uses no key', () => {
  const store = new IssueStore({ clock: manualClock() });
  assert.throws(() => store.create({ title: 'x', priority: 'nope' }));
  assert.equal(store.size, 0);
  assert.equal(store.create({ title: 'ok' }).key, 'ISS-1');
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

test('input arrays are not kept by the store', () => {
  const store = new IssueStore({ clock: manualClock() });
  const labels = ['a'];
  store.create({ title: 'x', labels });
  labels.push('zzz');
  assert.deepEqual(store.get('ISS-1').labels, ['a']);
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

test('formatTable', () => {
  const { store } = sample();
  assert.equal(
    formatTable(store.list().slice(0, 3)),
    [
      'KEY    STATUS  PRIORITY  TITLE                ASSIGNEE',
      '=====  ======  ========  ===================  ========',
      'ISS-1  open    urgent    Login page crashes   ann',
      'ISS-2  open    medium    Add dark mode        -',
      'ISS-3  open    low       Typo on signup page  bob',
    ].join('\n'),
  );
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

test('fromCSV checks the header', () => {
  assert.throws(() => fromCSV('id,name\n1,x\n'), code('CSV_HEADER'));
  assert.throws(() => fromCSV(''), code('CSV_HEADER'));
  assert.throws(() => fromCSV('\n\n'), code('CSV_HEADER'));
});

test('fromCSV rejects rows with the wrong number of fields', () => {
  const text = 'key,title,status,priority,labels,assignee,estimate,created,updated\nISS-1,A,open\n';
  assert.throws(() => fromCSV(text), code('CSV_ROW'));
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

test('countBy', () => {
  const { store } = sample();
  const issues = store.list();
  assert.deepEqual(countBy(issues, 'labels'), { bug: 2, ui: 2, feature: 1 });
  assert.deepEqual(countBy(issues, 'assignee'), { ann: 2, none: 1, bob: 1 });
  assert.deepEqual(countBy(issues, 'status'), { open: 3, in_progress: 1 });
});

test('parseArgs', () => {
  const spec = { label: { type: 'list', short: 'l' }, priority: { type: 'string', short: 'p' }, json: { type: 'boolean' } };
  assert.deepEqual(parseArgs(['add', 'Fix it', '-l', 'bug', '--label=ui', '-p', 'high', '--json'], spec), {
    positional: ['add', 'Fix it'],
    flags: { label: ['bug', 'ui'], priority: 'high', json: true },
  });
  assert.deepEqual(parseArgs([], spec).flags, { label: [], json: false });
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

test('cli set --no-labels', () => {
  const { store } = sample();
  const { exec } = cli(store);
  assert.equal(exec('set', 'ISS-1', '--no-labels'), 0);
  assert.deepEqual(store.get('ISS-1').labels, []);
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
