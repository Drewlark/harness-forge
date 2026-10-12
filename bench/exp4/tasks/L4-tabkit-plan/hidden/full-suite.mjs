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

// ---- cases ----
test('parseCsv reads a header and rows of strings', () => {
  const t = tk.parseCsv('a,b\n1,x\n2,\n');
  assert.deepEqual(t, { columns: ['a', 'b'], rows: [{ a: '1', b: 'x' }, { a: '2', b: '' }] });
});

test('parseCsv handles quotes, doubled quotes, CRLF and line breaks in fields', () => {
  const t = tk.parseCsv(fixture('people.csv'));
  assert.deepEqual(t.columns, ['name', 'city', 'note']);
  assert.deepEqual(t.rows, [
    { name: 'Smith, Ann', city: 'Leeds', note: 'said "hi"' },
    { name: 'Bo', city: 'New\nYork', note: '' },
    { name: 'Cy', city: 'Paris', note: 'ok' },
  ]);
});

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

test('parseCsv reports rows with the wrong number of fields', () => {
  assert.throws(() => tk.parseCsv('a,b\n1,2\n3\n'), (e) => e.message === 'row 2 has 1 fields, expected 2');
  assert.throws(() => tk.parseCsv('a\n1,2\n'), (e) => e.message === 'row 1 has 2 fields, expected 1');
});

test('parseCsv errors for bad headers and unterminated quotes', () => {
  assert.throws(() => tk.parseCsv(''), /no header row/);
  assert.throws(() => tk.parseCsv('a,a\n'), /duplicate column: a/);
  assert.throws(() => tk.parseCsv('a,,b\n'), /empty column name at position 2/);
  assert.throws(() => tk.parseCsv('a\n"open\n'), /unterminated quoted field/);
});

test('parseCsv of a header line alone has no rows', () => {
  assert.deepEqual(tk.parseCsv('a,b\n'), { columns: ['a', 'b'], rows: [] });
});

test('stringifyCsv writes the header, rows and a trailing newline', () => {
  const t = tk.createTable(['a', 'b', 'c'], [{ a: 1, b: null, c: true }, { a: 2.5, b: 'x' }]);
  assert.equal(tk.stringifyCsv(t), 'a,b,c\n1,,true\n2.5,x,\n');
});

test('stringifyCsv quotes only fields with a comma, a quote or a line break', () => {
  const t = tk.createTable(['v'], [{ v: 'a,b' }, { v: 'say "x"' }, { v: 'two\nlines' }, { v: 'semi;colon' }, { v: 'tab\there' }]);
  assert.equal(tk.stringifyCsv(t), 'v\n"a,b"\n"say ""x"""\n"two\nlines"\nsemi;colon\ntab\there\n');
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

test('createTable checks columns and rows', () => {
  assert.throws(() => tk.createTable('a,b'), /columns must be an array of names/);
  assert.throws(() => tk.createTable(['a', 'a']), /duplicate column: a/);
  assert.throws(() => tk.createTable(['a', '']), /empty column name at position 2/);
  assert.throws(() => tk.createTable(['a'], [{ b: 1 }]), /unknown column: b/);
  assert.throws(() => tk.createTable(['a'], [{ a: 1 }, [1]]), /row 2 is not an object/);
  assert.throws(() => tk.createTable(['a'], 'rows'), /rows must be an array/);
});

test('createTable copies its input', () => {
  const columns = ['a'];
  const rows = [{ a: 1 }];
  const t = tk.createTable(columns, rows);
  t.rows[0].a = 2;
  t.columns.push('b');
  assert.deepEqual(rows, [{ a: 1 }]);
  assert.deepEqual(columns, ['a']);
});

test('fromArrays and toArrays', () => {
  const t = tk.fromArrays(['a', 'b'], [[1, 'x'], [2, undefined]]);
  assert.deepEqual(t.rows, [{ a: 1, b: 'x' }, { a: 2, b: null }]);
  assert.deepEqual(tk.toArrays(t), [['a', 'b'], [1, 'x'], [2, null]]);
});

test('fromArrays checks row lengths', () => {
  assert.throws(() => tk.fromArrays(['a', 'b'], [[1, 2], [3]]), (e) => e.message === 'row 2 has 1 values, expected 2');
});

test('column returns the values of a column', () => {
  assert.deepEqual(tk.column(sales(), 'qty'), [3, null, 5, 2, 7, 1]);
  assert.throws(() => tk.column(sales(), 'cost'), (e) => e.message === 'unknown column: cost');
});

test('inferType recognizes numbers', () => {
  assert.equal(tk.inferType(['1', '-2', '3.25', 4, null, '']), 'number');
  assert.equal(tk.inferType(['1', '1e3']), 'string');
  assert.equal(tk.inferType(['.5']), 'string');
});

test('inferType recognizes booleans, dates and strings', () => {
  assert.equal(tk.inferType(['true', 'FALSE', false, '']), 'boolean');
  assert.equal(tk.inferType(['2026-01-05', null]), 'date');
  assert.equal(tk.inferType(['2026-01-05', 'soon']), 'string');
  assert.equal(tk.inferType([]), 'string');
  assert.equal(tk.inferType([null, '']), 'string');
});

test('coerceValue converts to each type', () => {
  assert.equal(tk.coerceValue('42', 'number'), 42);
  assert.equal(tk.coerceValue('-0.5', 'number'), -0.5);
  assert.equal(tk.coerceValue('True', 'boolean'), true);
  assert.equal(tk.coerceValue('2026-02-03', 'date'), '2026-02-03');
  assert.equal(tk.coerceValue(7, 'string'), '7');
  assert.equal(tk.coerceValue('', 'number'), null);
  assert.equal(tk.coerceValue(undefined, 'string'), null);
});

test('coerceValue errors', () => {
  assert.throws(() => tk.coerceValue('abc', 'number'), (e) => e.message === 'cannot convert "abc" to number');
  assert.throws(() => tk.coerceValue('yes', 'boolean'), /cannot convert "yes" to boolean/);
  assert.throws(() => tk.coerceValue('x', 'money'), (e) => e.message === 'unknown type: money');
});

test('coerce infers a type for every column', () => {
  const t = sales();
  assert.deepEqual(t.rows[0], { region: 'north', product: 'apple', qty: 3, price: 0.5, date: '2026-01-05' });
  assert.equal(t.rows[1].qty, null);
  assert.equal(t.rows[5].price, 2);
});

test('coerce with types converts only the given columns', () => {
  const raw = tk.parseCsv(fixture('sales.csv'));
  const t = tk.coerce(raw, { qty: 'number' });
  assert.equal(t.rows[0].qty, 3);
  assert.equal(t.rows[0].price, '0.5');
  assert.equal(raw.rows[0].qty, '3');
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

test('select keeps columns in the given order', () => {
  const t = tk.select(sales(), ['qty', 'region']);
  assert.deepEqual(t.columns, ['qty', 'region']);
  assert.deepEqual(t.rows[0], { qty: 3, region: 'north' });
  assert.deepEqual(Object.keys(t.rows[0]), ['qty', 'region']);
});

test('select errors', () => {
  assert.throws(() => tk.select(sales(), ['qty', 'qty']), /duplicate column: qty/);
  assert.throws(() => tk.select(sales(), ['nope']), /unknown column: nope/);
});

test('exclude drops columns', () => {
  assert.deepEqual(tk.exclude(sales(), ['date', 'price']).columns, ['region', 'product', 'qty']);
  assert.throws(() => tk.exclude(sales(), ['nope']), /unknown column: nope/);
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

test('where with an object compares with ===', () => {
  assert.deepEqual(tk.where(sales(), { region: 'north', product: 'pear' }).rows.map((r) => r.qty), [5]);
  assert.equal(tk.where(sales(), { qty: '3' }).rows.length, 0);
  assert.deepEqual(tk.where(sales(), {}).rows.length, 6);
});

test('where errors', () => {
  assert.throws(() => tk.where(sales(), 'qty > 2'), /predicate must be a function or an object/);
  assert.throws(() => tk.where(sales(), { nope: 1 }), /unknown column: nope/);
});

test('sortBy compares numbers numerically and text by character code', () => {
  const t = T(['v'], [10], [9], [100]);
  assert.deepEqual(tk.column(tk.sortBy(t, 'v'), 'v'), [9, 10, 100]);
  const s = T(['v'], ['10'], ['9'], ['B'], ['a']);
  assert.deepEqual(tk.column(tk.sortBy(s, 'v'), 'v'), ['10', '9', 'B', 'a']);
});

test('sortBy with several keys is stable', () => {
  const t = tk.sortBy(sales(), ['product', 'region']);
  assert.deepEqual(t.rows.map((r) => `${r.product}/${r.region}`), ['apple/east', 'apple/north', 'apple/south', 'pear/north', 'pear/south', 'plum/north']);
  const u = tk.sortBy(sales(), 'region');
  assert.deepEqual(u.rows.map((r) => r.product), ['apple', 'apple', 'pear', 'plum', 'pear', 'apple']);
});

test('sortBy puts missing values last', () => {
  assert.deepEqual(tk.column(tk.sortBy(sales(), 'qty'), 'qty'), [1, 2, 3, 5, 7, null]);
});

test('sortBy errors for unknown columns and leaves the input alone', () => {
  const t = sales();
  const before = JSON.stringify(t);
  tk.sortBy(t, 'qty');
  assert.equal(JSON.stringify(t), before);
  assert.throws(() => tk.sortBy(t, ['qty', 'nope']), (e) => e.message === 'unknown column: nope');
});

test('aggregate ignores missing values', () => {
  const v = [3, null, 5, undefined, 1];
  assert.equal(tk.aggregate(v, 'count'), 3);
  assert.equal(tk.aggregate(v, 'sum'), 9);
  assert.equal(tk.aggregate(v, 'min'), 1);
  assert.equal(tk.aggregate(v, 'max'), 5);
  assert.equal(tk.aggregate(v, 'mean'), 3);
});

test('aggregate of no values', () => {
  assert.equal(tk.aggregate([null], 'count'), 0);
  assert.equal(tk.aggregate([], 'sum'), 0);
  assert.equal(tk.aggregate([], 'min'), null);
  assert.equal(tk.aggregate([null], 'max'), null);
  assert.equal(tk.aggregate([], 'mean'), null);
});

test('aggregate min and max work on text', () => {
  assert.equal(tk.aggregate(['pear', 'apple', 'plum'], 'min'), 'apple');
  assert.equal(tk.aggregate(['pear', 'apple', 'plum'], 'max'), 'plum');
});

test('aggregate errors', () => {
  assert.throws(() => tk.aggregate([1, 'x'], 'sum'), (e) => e instanceof TypeError && e.message === 'not a number: x');
  assert.throws(() => tk.aggregate(['x'], 'mean'), TypeError);
  assert.throws(() => tk.aggregate([1], 'avg'), (e) => e.message === 'unknown aggregate: avg');
});

test('AGGREGATES lists the aggregates', () => {
  assert.deepEqual(tk.AGGREGATES.slice(0, 5), ['count', 'sum', 'min', 'max', 'mean']);
  assert.ok(Object.isFrozen(tk.AGGREGATES));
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

test('groupBy with several keys and no aggregations', () => {
  const g = tk.groupBy(sales(), ['product', 'price'], {});
  assert.deepEqual(g.rows, [
    { product: 'apple', price: 0.5 },
    { product: 'pear', price: 1.25 },
    { product: 'apple', price: 0.55 },
    { product: 'plum', price: 2 },
  ]);
  assert.deepEqual(tk.groupBy(sales(), 'region').columns, ['region']);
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

test('summarize a number column', () => {
  assert.deepEqual(tk.summarize(sales(), 'qty'), { count: 5, nulls: 1, min: 1, max: 7, mean: 3.6, sum: 18 });
  assert.deepEqual(tk.summarize(tk.createTable(['x'], [{ x: null }]), 'x'), { count: 0, nulls: 1, min: null, max: null, mean: null, sum: 0 });
});

test('summarize errors', () => {
  assert.throws(() => tk.summarize(sales(), 'region'), (e) => e instanceof TypeError && e.message === 'column region is not numeric');
  assert.throws(() => tk.summarize(sales(), 'nope'), /unknown column: nope/);
});

test('formatValue', () => {
  assert.equal(tk.formatValue(null), '');
  assert.equal(tk.formatValue(undefined), '');
  assert.equal(tk.formatValue(3), '3');
  assert.equal(tk.formatValue(2.5), '2.5');
  assert.equal(tk.formatValue(1 / 3), '0.33');
  assert.equal(tk.formatValue(2.999), '3');
  assert.equal(tk.formatValue(false), 'false');
  assert.equal(tk.formatValue('x'), 'x');
});

test('formatTable draws a grid with right-aligned numbers and a row count', () => {
  const t = tk.select(sales(), ['product', 'qty', 'price']);
  assert.equal(tk.formatTable(tk.where(t, (r, i) => i < 3)), [
    '| product | qty | price |',
    '|---------|-----|-------|',
    '| apple   |   3 |   0.5 |',
    '| pear    |     |  1.25 |',
    '| pear    |   5 |  1.25 |',
    '(3 rows)',
  ].join('\n'));
});

test('formatTable of one row and of no rows', () => {
  assert.equal(tk.formatTable(T(['a'], ['x'])), '| a |\n|---|\n| x |\n(1 row)');
  assert.equal(tk.formatTable(tk.createTable(['name', 'n'])), '| name | n |\n|------|---|\n(0 rows)');
});

test('formatTable cuts long values at maxWidth', () => {
  const t = T(['text'], ['abcdefghijklmnopqrstuvwxyz']);
  assert.equal(tk.formatTable(t).split('\n')[2], '| abcdefghijklmnopqrs… |');
  assert.equal(tk.formatTable(t, { maxWidth: 5 }).split('\n')[2], '| abcd… |');
  assert.throws(() => tk.formatTable(t, { maxWidth: 1 }), RangeError);
});

test('formatTable left-aligns columns that mix text and numbers', () => {
  assert.equal(tk.formatTable(T(['v'], [1], ['abc'], [null])), '| v   |\n|-----|\n| 1   |\n| abc |\n|     |\n(3 rows)');
});

test('parseDate accepts real calendar dates only', () => {
  assert.deepEqual(tk.parseDate('2024-02-29'), { year: 2024, month: 2, day: 29 });
  for (const bad of ['2026-02-29', '2026-13-01', '2026-1-05', 'today', '2026-04-31']) assert.throws(() => tk.parseDate(bad), (e) => e.message === `invalid date: ${bad}`);
});

test('daysBetween', () => {
  assert.equal(tk.daysBetween('2026-01-01', '2026-03-01'), 59);
  assert.equal(tk.daysBetween('2024-01-01', '2024-03-01'), 60);
  assert.equal(tk.daysBetween('2026-01-10', '2026-01-03'), -7);
});

test('addDays', () => {
  assert.equal(tk.addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(tk.addDays('2026-03-01', -1), '2026-02-28');
  assert.throws(() => tk.addDays('2026-03-01', 1.5), RangeError);
  assert.throws(() => tk.addDays('2026-3-1', 1), /invalid date/);
});

test('weekday', () => {
  assert.equal(tk.weekday('2026-10-12'), 'Mon');
  assert.equal(tk.weekday('2026-10-18'), 'Sun');
});

test('describe gives type, count, nulls and distinct per column', () => {
  const d = tk.describe(tk.parseCsv(fixture('sales.csv')));
  assert.deepEqual(d.columns, ['column', 'type', 'count', 'nulls', 'distinct']);
  assert.deepEqual(d.rows, [
    { column: 'region', type: 'string', count: 6, nulls: 0, distinct: 3 },
    { column: 'product', type: 'string', count: 6, nulls: 0, distinct: 3 },
    { column: 'qty', type: 'number', count: 5, nulls: 1, distinct: 5 },
    { column: 'price', type: 'number', count: 6, nulls: 0, distinct: 4 },
    { column: 'date', type: 'date', count: 6, nulls: 0, distinct: 5 },
  ]);
  assert.equal(tk.describe(T(['v'], [1], ['1'])).rows[0].distinct, 2);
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

test('cli run csv and describe formats', () => {
  const read = (p) => fixture(p);
  assert.equal(run(['sales.csv', '--format', 'csv', '--select', 'region', '--limit', '2'], read), 'region\nnorth\nsouth\n');
  const d = run(['sales.csv', '--format', 'describe'], read).split('\n');
  assert.equal(d[0], '| column  | type   | count | nulls | distinct |');
  assert.equal(d[d.length - 1], '(5 rows)');
});

test('cli --where compares the text in the file, before --types', () => {
  const read = (p) => fixture(p);
  assert.equal(run(['sales.csv', '--where', 'price=2', '--format', 'csv'], read), 'region,product,qty,price,date\nnorth,plum,1,2,2026-01-09\n');
  assert.equal(run(['sales.csv', '--where', 'price=2.0', '--format', 'csv', '--types'], read), 'region,product,qty,price,date\n');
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
