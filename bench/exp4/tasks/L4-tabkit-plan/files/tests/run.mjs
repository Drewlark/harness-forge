// Tests for tabkit. Run: node tests/run.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as tk from '../src/index.mjs';
import { parseArgs, run } from '../src/cli.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const sales = () => tk.coerce(tk.parseCsv(fixture('sales.csv')));
const T = (columns, ...arrays) => tk.fromArrays(columns, arrays);

test('parseCsv skips blank lines and accepts a missing final newline', () => {
  assert.deepEqual(tk.parseCsv('a\n\n1\n\n\n2').rows, [{ a: '1' }, { a: '2' }]);
});

test('parseCsv without a header names columns c1, c2, ...', () => {
  assert.deepEqual(tk.parseCsv('x,y\n1,2\n', { header: false }), { columns: ['c1', 'c2'], rows: [{ c1: 'x', c2: 'y' }, { c1: '1', c2: '2' }] });
  assert.deepEqual(tk.parseCsv('', { header: false }), { columns: [], rows: [] });
});

test('parseCsv trim option trims names and values', () => {
  assert.deepEqual(tk.parseCsv(' a , b \n 1 ,"  x  "\n', { trim: true }), { columns: ['a', 'b'], rows: [{ a: '1', b: 'x' }] });
  assert.deepEqual(tk.parseCsv('a\n 1 \n').rows, [{ a: ' 1 ' }]);
});

test('parseCsv of a header line alone has no rows', () => {
  assert.deepEqual(tk.parseCsv('a,b\n'), { columns: ['a', 'b'], rows: [] });
});

test('stringifyCsv writes the header, rows and a trailing newline', () => {
  const t = tk.createTable(['a', 'b', 'c'], [{ a: 1, b: null, c: true }, { a: 2.5, b: 'x' }]);
  assert.equal(tk.stringifyCsv(t), 'a,b,c\n1,,true\n2.5,x,\n');
});

test('stringifyCsv and parseCsv round-trip', () => {
  const t = tk.parseCsv(fixture('people.csv'));
  assert.deepEqual(tk.parseCsv(tk.stringifyCsv(t)), t);
});

test('createTable fills missing values with null and keeps column order', () => {
  const t = tk.createTable(['b', 'a'], [{ a: 1 }, { b: 2, a: undefined }]);
  assert.deepEqual(t, { columns: ['b', 'a'], rows: [{ b: null, a: 1 }, { b: 2, a: null }] });
  assert.deepEqual(Object.keys(t.rows[0]), ['b', 'a']);
  assert.deepEqual(tk.createTable(['x']), { columns: ['x'], rows: [] });
});

test('inferType recognizes booleans, dates and strings', () => {
  assert.equal(tk.inferType(['true', 'FALSE', false, '']), 'boolean');
  assert.equal(tk.inferType(['2026-01-05', null]), 'date');
  assert.equal(tk.inferType(['2026-01-05', 'soon']), 'string');
  assert.equal(tk.inferType([]), 'string');
  assert.equal(tk.inferType([null, '']), 'string');
});

test('coerceValue errors', () => {
  assert.throws(() => tk.coerceValue('abc', 'number'), (e) => e.message === 'cannot convert "abc" to number');
  assert.throws(() => tk.coerceValue('yes', 'boolean'), /cannot convert "yes" to boolean/);
  assert.throws(() => tk.coerceValue('x', 'money'), (e) => e.message === 'unknown type: money');
});

test('coerce errors name the row and column', () => {
  const t = tk.createTable(['n'], [{ n: '1' }, { n: 'x' }]);
  assert.throws(() => tk.coerce(t, { n: 'number' }), (e) => e.message === 'row 2, column n: cannot convert "x" to number');
  assert.throws(() => tk.coerce(t, { m: 'number' }), /unknown column: m/);
});

test('TYPES lists the type names', () => {
  assert.deepEqual([...tk.TYPES], ['number', 'boolean', 'date', 'string']);
  assert.ok(Object.isFrozen(tk.TYPES));
});

test('where with a function gets the row and its index', () => {
  const seen = [];
  const t = tk.where(sales(), (row, i) => {
    seen.push(i);
    return row.qty > 2;
  });
  assert.deepEqual(t.rows.map((r) => r.qty), [3, 5, 7]);
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5]);
});

test('sortBy errors for unknown columns and leaves the input alone', () => {
  const t = sales();
  const before = JSON.stringify(t);
  tk.sortBy(t, 'qty');
  assert.equal(JSON.stringify(t), before);
  assert.throws(() => tk.sortBy(t, ['qty', 'nope']), (e) => e.message === 'unknown column: nope');
});

test('groupBy aggregates each group in first-seen order', () => {
  const g = tk.groupBy(sales(), 'region', { orders: 'count', units: ['sum', 'qty'], top: ['max', 'price'] });
  assert.deepEqual(g.columns, ['region', 'orders', 'units', 'top']);
  assert.deepEqual(g.rows, [
    { region: 'north', orders: 3, units: 9, top: 2 },
    { region: 'south', orders: 2, units: 7, top: 1.25 },
    { region: 'east', orders: 1, units: 2, top: 0.5 },
  ]);
});

test('groupBy errors', () => {
  assert.throws(() => tk.groupBy(sales(), 'region', { x: ['avg', 'qty'] }), /unknown aggregate: avg/);
  assert.throws(() => tk.groupBy(sales(), 'nope', {}), /unknown column: nope/);
  assert.throws(() => tk.groupBy(sales(), 'region', { x: ['sum', 'nope'] }), /unknown column: nope/);
  assert.throws(() => tk.groupBy(sales(), 'region', { x: 'sum' }), /bad aggregation for x/);
  assert.throws(() => tk.groupBy(sales(), 'region', { region: 'count' }), /duplicate column: region/);
});

test('sum and mean', () => {
  assert.equal(tk.sum([1, null, 2.5]), 3.5);
  assert.equal(tk.sum([]), 0);
  assert.equal(tk.mean([2, 4, null]), 3);
  assert.equal(tk.mean([null]), null);
});

test('summarize errors', () => {
  assert.throws(() => tk.summarize(sales(), 'region'), (e) => e instanceof TypeError && e.message === 'column region is not numeric');
  assert.throws(() => tk.summarize(sales(), 'nope'), /unknown column: nope/);
});

test('formatTable of one row and of no rows', () => {
  assert.equal(tk.formatTable(T(['a'], ['x'])), '| a |\n|---|\n| x |\n(1 row)');
  assert.equal(tk.formatTable(tk.createTable(['name', 'n'])), '| name | n |\n|------|---|\n(0 rows)');
});

test('formatTable left-aligns columns that mix text and numbers', () => {
  assert.equal(tk.formatTable(T(['v'], [1], ['abc'], [null])), '| v   |\n|-----|\n| 1   |\n| abc |\n|     |\n(3 rows)');
});

test('parseDate accepts real calendar dates only', () => {
  assert.deepEqual(tk.parseDate('2024-02-29'), { year: 2024, month: 2, day: 29 });
  for (const bad of ['2026-02-29', '2026-13-01', '2026-1-05', 'today', '2026-04-31']) assert.throws(() => tk.parseDate(bad), (e) => e.message === `invalid date: ${bad}`);
});

test('weekday', () => {
  assert.equal(tk.weekday('2026-10-12'), 'Mon');
  assert.equal(tk.weekday('2026-10-18'), 'Sun');
});

test('cli parseArgs reads options', () => {
  assert.deepEqual(parseArgs(['f.csv']), { file: 'f.csv', select: null, where: [], sort: null, limit: null, types: false, format: 'table' });
  assert.deepEqual(parseArgs(['--select', 'a, b', 'f.csv', '--where', 'x=1=2', '--where', 'y=', '--sort', 'a', '--limit', '3', '--types', '--format', 'csv']), {
    file: 'f.csv', select: ['a', 'b'], where: [['x', '1=2'], ['y', '']], sort: 'a', limit: 3, types: true, format: 'csv',
  });
});

test('cli parseArgs errors', () => {
  assert.throws(() => parseArgs([]), /no input file/);
  assert.throws(() => parseArgs(['f', '--select']), /missing value for --select/);
  assert.throws(() => parseArgs(['f', '--sort', '--types']), /missing value for --sort/);
  assert.throws(() => parseArgs(['f', '--where', '=1']), /bad --where: =1/);
  assert.throws(() => parseArgs(['f', '--limit', '-1']), /bad --limit: -1/);
  assert.throws(() => parseArgs(['f', '--format', 'xml']), /unknown format: xml/);
  assert.throws(() => parseArgs(['f', '--verbose']), /unknown option: --verbose/);
  assert.throws(() => parseArgs(['f', 'g']), /unexpected argument: g/);
});

test('cli run filters, converts, sorts, limits and selects', () => {
  const read = (p) => fixture(p);
  const out = run(['sales.csv', '--where', 'region=north', '--types', '--sort', 'qty', '--limit', '2', '--select', 'product,qty'], read);
  assert.equal(out, '| product | qty |\n|---------|-----|\n| plum    |   1 |\n| apple   |   3 |\n(2 rows)');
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
