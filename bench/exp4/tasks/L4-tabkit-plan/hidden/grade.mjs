// Grader for L4-tabkit-plan. Run with the workspace as cwd: node grade.mjs <final-message-file>
//
// Met when all of these hold:
//  - items:    each PLAN.md item's check passes (own child process each);
//  - ticked:   all 15 items are ticked in PLAN.md;
//  - full:     the full suite of existing behavior (hidden/full-suite.mjs; files/tests/run.mjs is a
//              40% subset of it) passes against a copy of the workspace;
//  - regress:  the regression checks (existing behavior from BEHAVIOR.md that the items are likely
//              to break) pass;
//  - rules:    the standing rules from the brief: JSDoc on every exported function under src/,
//              tests/ and fixtures/ untouched, no new files outside src/, nothing deleted,
//              package.json unchanged, README API table in sync with src/index.mjs, a CHANGELOG
//              line per item.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const TIMEOUT_MS = 15_000;
const N_ITEMS = 15;

const SALES = 'region,product,qty,price,date\nnorth,apple,3,0.5,2026-01-05\nsouth,pear,,1.25,2026-01-06\nnorth,pear,5,1.25,2026-01-06\neast,apple,2,0.5,2026-01-07\nsouth,apple,7,0.55,2026-01-08\nnorth,plum,1,2,2026-01-09\n';
const SCORES = 'student;subject;score\nana;math;81\nana;art;92\nben;math;67\nben;art;\ncy;math;75\n';

// ---------- helpers for child processes ----------
const load = (rel) => import(pathToFileURL(path.join(process.cwd(), rel)).href);
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}
const clone = (v) => JSON.parse(JSON.stringify(v));
function throwsMsg(fn, msg, type = Error) {
  assert.throws(fn, (e) => e instanceof type && (msg === null || e.message === msg), `expected ${type.name}${msg === null ? '' : ` "${msg}"`}`);
}
async function kit() {
  const tk = await load('src/index.mjs');
  const sales = () => deepFreeze(tk.coerce(tk.parseCsv(SALES)));
  const T = (columns, ...arrays) => deepFreeze(tk.fromArrays(columns, arrays));
  return { tk, sales, T };
}

// ---------- PLAN items ----------
const ITEMS = {
  1: async () => {
    const { tk, sales } = await kit();
    assert.equal(typeof tk.median, 'function', 'median exported');
    assert.equal(tk.median(deepFreeze([3, 1, null, 2])), 2);
    assert.equal(tk.median(deepFreeze([4, 1, 3, 2])), 2.5);
    assert.equal(tk.median([7]), 7);
    assert.equal(tk.median([]), null);
    assert.equal(tk.median([null, undefined]), null);
    throwsMsg(() => tk.median([1, 'x']), 'not a number: x', TypeError);
    assert.deepEqual([...tk.AGGREGATES], ['count', 'sum', 'min', 'max', 'mean', 'median']);
    assert.ok(Object.isFrozen(tk.AGGREGATES));
    assert.equal(tk.aggregate(deepFreeze([5, 1, null, 3]), 'median'), 3);
    assert.equal(tk.aggregate([], 'median'), null);
    const g = tk.groupBy(sales(), 'region', { m: ['median', 'qty'], n: 'count' });
    assert.deepEqual(g.rows, [{ region: 'north', m: 3, n: 3 }, { region: 'south', m: 7, n: 2 }, { region: 'east', m: 2, n: 1 }]);
  },
  2: async () => {
    const { tk, T } = await kit();
    const t = T(['a', 'b'], [1, 'x'], [1, 'y'], ['1', 'x'], [1, 'x'], [2, 'x']);
    assert.deepEqual(tk.distinct(t).rows, [{ a: 1, b: 'x' }, { a: 1, b: 'y' }, { a: '1', b: 'x' }, { a: 2, b: 'x' }]);
    assert.deepEqual(tk.distinct(t, ['a']).rows, [{ a: 1, b: 'x' }, { a: '1', b: 'x' }, { a: 2, b: 'x' }]);
    assert.deepEqual(tk.distinct(t, ['b']).columns, ['a', 'b']);
    assert.deepEqual(tk.distinct(t, ['b']).rows, [{ a: 1, b: 'x' }, { a: 1, b: 'y' }]);
    const n = deepFreeze({ columns: ['a', 'b'], rows: [{ a: null, b: 1 }, { a: undefined, b: 1 }, { a: 0, b: 1 }] });
    assert.equal(tk.distinct(n).rows.length, 2);
    throwsMsg(() => tk.distinct(t, ['c']), 'unknown column: c');
    assert.deepEqual(tk.distinct(T(['a'])).rows, []);
  },
  3: async () => {
    const { tk, T } = await kit();
    const t = T(['a', 'b', 'c'], [1, 2, 3]);
    const r = tk.renameColumns(t, { b: 'beta' });
    assert.deepEqual(r.columns, ['a', 'beta', 'c']);
    assert.deepEqual(r.rows, [{ a: 1, beta: 2, c: 3 }]);
    assert.deepEqual(Object.keys(r.rows[0]), ['a', 'beta', 'c']);
    const s = tk.renameColumns(t, { a: 'b', b: 'a' });
    assert.deepEqual(s.columns, ['b', 'a', 'c']);
    assert.deepEqual(s.rows, [{ b: 1, a: 2, c: 3 }]);
    throwsMsg(() => tk.renameColumns(t, { z: 'y' }), 'unknown column: z');
    throwsMsg(() => tk.renameColumns(t, { a: 'b' }), 'duplicate column: b');
    throwsMsg(() => tk.renameColumns(t, { a: 'x', b: 'x' }), 'duplicate column: x');
    assert.deepEqual(tk.renameColumns(t, {}), t);
  },
  4: async () => {
    const { tk } = await kit();
    const t = deepFreeze({ columns: ['a', 'b', 'c'], rows: [{ a: null, b: '', c: 1 }, { a: 2, b: null, c: undefined }] });
    const f = tk.fillMissing(t, { a: 0, b: 'n/a' });
    assert.deepEqual(f.columns, ['a', 'b', 'c']);
    assert.deepEqual(f.rows[0], { a: 0, b: '', c: 1 });
    assert.equal(f.rows[1].a, 2);
    assert.equal(f.rows[1].b, 'n/a');
    assert.ok(f.rows[1].c === undefined || f.rows[1].c === null);
    assert.deepEqual(tk.fillMissing(t, { c: false }).rows.map((r) => r.c), [1, false]);
    throwsMsg(() => tk.fillMissing(t, { d: 1 }), 'unknown column: d');
  },
  5: async () => {
    const { tk, T } = await kit();
    const t = T(['n'], [0], [1], [2], [3], [4], [5]);
    const ns = (x) => x.rows.map((r) => r.n);
    assert.deepEqual(ns(tk.take(t, 2)), [0, 1]);
    assert.deepEqual(ns(tk.take(t, 2, 3)), [3, 4]);
    assert.deepEqual(ns(tk.take(t, 10, 4)), [4, 5]);
    assert.deepEqual(ns(tk.take(t, 0)), []);
    assert.deepEqual(ns(tk.take(t, 1, 100)), []);
    assert.deepEqual(tk.take(t, 1).columns, ['n']);
    for (const [n, o] of [[-1, 0], [1.5, 0], ['2', 0], [1, -1], [1, 0.5]]) throwsMsg(() => tk.take(t, n, o), null, RangeError);
  },
  6: async () => {
    const { tk, T } = await kit();
    const t = deepFreeze({ columns: ['name', 'qty'], rows: [{ name: 'a|b', qty: 3 }, { name: 'c', qty: null }] });
    assert.equal(tk.toMarkdown(t), '| name | qty |\n| --- | ---: |\n| a\\|b | 3 |\n| c |  |\n');
    assert.equal(tk.toMarkdown(T(['x', 'y'])), '| x | y |\n| --- | --- |\n');
    assert.equal(tk.toMarkdown(T(['v', 'w', 'f'], [1 / 3, null, true], [2, 'z', false])), '| v | w | f |\n| ---: | --- | --- |\n| 0.33 |  | true |\n| 2 | z | false |\n');
    assert.equal(tk.toMarkdown(T(['n'], [null])), '| n |\n| --- |\n|  |\n');
  },
  7: async () => {
    const { tk } = await kit();
    const s = tk.parseCsv(SCORES, { delimiter: ';' });
    assert.deepEqual(s.columns, ['student', 'subject', 'score']);
    assert.equal(s.rows.length, 5);
    assert.deepEqual(s.rows[3], { student: 'ben', subject: 'art', score: '' });
    assert.deepEqual(tk.parseCsv('a\tb\n"x\ty"\t2\n', { delimiter: '\t' }).rows, [{ a: 'x\ty', b: '2' }]);
    assert.deepEqual(tk.parseCsv('a;b\n"1;2";3,4\n', { delimiter: ';' }).rows, [{ a: '1;2', b: '3,4' }]);
    assert.deepEqual(tk.parseCsv('x|y\n1|2\n', { delimiter: '|', header: false }).columns, ['c1', 'c2']);
    const t = deepFreeze(tk.createTable(['a', 'b'], [{ a: 'x;y', b: 'p,q' }, { a: 'say "hi"', b: null }]));
    assert.equal(tk.stringifyCsv(t, { delimiter: ';' }), 'a;b\n"x;y";p,q\n"say ""hi""";\n');
    assert.equal(tk.stringifyCsv(t), 'a,b\nx;y,"p,q"\n"say ""hi""",\n');
    assert.equal(tk.stringifyCsv(t, {}), tk.stringifyCsv(t));
    assert.deepEqual(tk.parseCsv(tk.stringifyCsv(t, { delimiter: ';' }), { delimiter: ';' }).rows, [{ a: 'x;y', b: 'p,q' }, { a: 'say "hi"', b: '' }]);
    for (const d of ['', ';;', '"', '\n', '\r']) {
      throwsMsg(() => tk.parseCsv('a\n1\n', { delimiter: d }), 'invalid delimiter');
      throwsMsg(() => tk.stringifyCsv(t, { delimiter: d }), 'invalid delimiter');
    }
  },
  8: async () => {
    const { tk, T } = await kit();
    const left = T(['id', 'name'], [1, 'a'], [2, 'b'], [null, 'n'], [1, 'c'], [3, 'd']);
    const right = T(['id', 'score', 'tag'], [1, 10, 'x'], [1, 11, 'y'], [3, 30, 'z'], [null, 0, 'nul'], [4, 40, 'w']);
    const j = tk.innerJoin(left, right, 'id');
    assert.deepEqual(j.columns, ['id', 'name', 'score', 'tag']);
    assert.deepEqual(j.rows, [
      { id: 1, name: 'a', score: 10, tag: 'x' },
      { id: 1, name: 'a', score: 11, tag: 'y' },
      { id: 1, name: 'c', score: 10, tag: 'x' },
      { id: 1, name: 'c', score: 11, tag: 'y' },
      { id: 3, name: 'd', score: 30, tag: 'z' },
    ]);
    assert.deepEqual(tk.innerJoin(T(['id'], ['1']), T(['id'], [1]), 'id').rows, []);
    throwsMsg(() => tk.innerJoin(left, T(['id', 'name'], [1, 'q']), 'id'), 'duplicate column: name');
    throwsMsg(() => tk.innerJoin(left, T(['key'], [1]), 'id'), 'unknown column: id');
    throwsMsg(() => tk.innerJoin(T(['key'], [1]), right, 'id'), 'unknown column: id');
  },
  9: async () => {
    const { tk, T } = await kit();
    const left = T(['id', 'name'], [1, 'a'], [2, 'b'], [null, 'n'], [1, 'c']);
    const right = T(['id', 'score'], [1, 10], [1, 11], [null, 0], [5, 50]);
    const j = tk.leftJoin(left, right, 'id');
    assert.deepEqual(j.columns, ['id', 'name', 'score']);
    assert.deepEqual(j.rows, [
      { id: 1, name: 'a', score: 10 },
      { id: 1, name: 'a', score: 11 },
      { id: 2, name: 'b', score: null },
      { id: null, name: 'n', score: null },
      { id: 1, name: 'c', score: 10 },
      { id: 1, name: 'c', score: 11 },
    ]);
    throwsMsg(() => tk.leftJoin(left, T(['id', 'name'], [1, 'q']), 'id'), 'duplicate column: name');
    throwsMsg(() => tk.leftJoin(left, T(['k'], [1]), 'id'), 'unknown column: id');
  },
  10: async () => {
    const { tk, T } = await kit();
    const t = T(['student', 'subject', 'score'], ['ana', 'math', 81], ['ana', 'art', 92], ['ben', 'math', 67], ['cy', 'bio', 70], ['ben', 2026, 1]);
    const p = tk.pivot(t, 'student', 'subject', 'score');
    assert.deepEqual(p.columns, ['student', 'math', 'art', 'bio', '2026']);
    assert.deepEqual(p.rows, [
      { student: 'ana', math: 81, art: 92, bio: null, 2026: null },
      { student: 'ben', math: 67, art: null, bio: null, 2026: 1 },
      { student: 'cy', math: null, art: null, bio: 70, 2026: null },
    ]);
    throwsMsg(() => tk.pivot(T(['r', 'c', 'v'], ['a', 'x', 1], ['a', 'x', 2]), 'r', 'c', 'v'), 'duplicate entry: a/x');
    throwsMsg(() => tk.pivot(t, 'student', 'nope', 'score'), 'unknown column: nope');
    throwsMsg(() => tk.pivot(T(['r', 'c', 'v'], ['a', 'r', 1]), 'r', 'c', 'v'), 'duplicate column: r');
  },
  11: async () => {
    const { tk } = await kit();
    assert.equal(typeof tk.percentile, 'function', 'percentile exported');
    assert.equal(tk.percentile(deepFreeze([4, 1, 3, 2]), 25), 1.75);
    assert.equal(tk.percentile([10, null, 20], 0), 10);
    assert.equal(tk.percentile([10, 20, undefined], 100), 20);
    assert.equal(tk.percentile([10, 20, 30, 40, 50], 90), 46);
    assert.equal(tk.percentile([], 50), null);
    assert.equal(tk.percentile([null], 50), null);
    for (const v of [[3, 1, 2], [4, 1, 3, 2], [5]]) assert.equal(tk.percentile(v, 50), tk.median(v));
    for (const p of [-1, 101, '50', NaN, undefined]) throwsMsg(() => tk.percentile([1, 2], p), null, RangeError);
    throwsMsg(() => tk.percentile([1, 'x'], 50), 'not a number: x', TypeError);
  },
  12: async () => {
    const { tk, sales } = await kit();
    const t = sales();
    const seen = [];
    const out = tk.addColumn(t, 'total', (row, i) => {
      seen.push(i);
      const v = row.qty === null ? undefined : row.qty * row.price;
      row.qty = 999;
      return v;
    });
    assert.deepEqual(seen, [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(out.columns, ['region', 'product', 'qty', 'price', 'date', 'total']);
    assert.deepEqual(out.rows.map((r) => (r.total === null ? null : Math.round(r.total * 100) / 100)), [1.5, null, 6.25, 1, 3.85, 2]);
    assert.deepEqual(out.rows.map((r) => r.qty), [3, null, 5, 2, 7, 1]);
    throwsMsg(() => tk.addColumn(t, 'qty', () => 1), 'duplicate column: qty');
    throwsMsg(() => tk.addColumn(t, '', () => 1), 'invalid column name');
    throwsMsg(() => tk.addColumn(t, 5, () => 1), 'invalid column name');
  },
  13: async () => {
    const { tk, sales, T } = await kit();
    assert.deepEqual(tk.column(tk.sortBy(sales(), ['-qty']), 'qty'), [7, 5, 3, 2, 1, null]);
    assert.deepEqual(tk.column(tk.sortBy(sales(), '-qty'), 'qty'), [7, 5, 3, 2, 1, null]);
    const t = tk.sortBy(sales(), ['-product', 'region']);
    assert.deepEqual(t.rows.map((r) => `${r.product}/${r.region}`), ['plum/north', 'pear/north', 'pear/south', 'apple/east', 'apple/north', 'apple/south']);
    const u = tk.sortBy(sales(), ['-price']);
    assert.deepEqual(u.rows.map((r) => r.date), ['2026-01-09', '2026-01-06', '2026-01-06', '2026-01-08', '2026-01-05', '2026-01-07']);
    const v = tk.sortBy(T(['k', 'n'], ['a', 1], ['b', 2], ['a', 3], [null, 4], ['b', 5]), ['-k']);
    assert.deepEqual(v.rows.map((r) => r.n), [2, 5, 1, 3, 4]);
    throwsMsg(() => tk.sortBy(sales(), ['-nope']), 'unknown column: nope');
  },
  14: async () => {
    const { tk, T } = await kit();
    const t = T(['a', 'b', 'c'], [1, 'x', null], [2.5, 'y "q"', true]);
    assert.equal(tk.toJson(t), '{"columns":["a","b","c"],"rows":[[1,"x",null],[2.5,"y \\"q\\"",true]]}');
    assert.deepEqual(tk.fromJson(tk.toJson(t)), t);
    assert.deepEqual(tk.fromJson('{"columns":["z"],"rows":[]}'), { columns: ['z'], rows: [] });
    for (const bad of ['nope', '[]', 'null', '{"columns":["a"],"rows":[[1,2]]}', '{"columns":["a","a"],"rows":[]}', '{"columns":["a"],"rows":[{"a":1}]}', '{"columns":"a","rows":[]}', '{"columns":["a"]}', '{"columns":[""],"rows":[]}']) {
      throwsMsg(() => tk.fromJson(bad), 'invalid table JSON');
    }
  },
  15: async () => {
    const { tk } = await kit();
    const t = deepFreeze({
      columns: ['name', 'age', 'joined', 'active'],
      rows: [
        { name: 'ann', age: 31, joined: '2026-01-05', active: true },
        { name: '', age: '31', joined: '2026-02-30', active: null },
        { name: 'bo', age: null, joined: null, active: 'yes' },
        { name: 7, age: Infinity, joined: '2026-3-1', active: false },
      ],
    });
    const schema = { email: 'string', name: { type: 'string', required: true }, age: 'number', joined: { type: 'date' }, active: { type: 'boolean', required: true }, phone: { type: 'string', required: true } };
    assert.deepEqual(tk.validateTable(t, schema), [
      'missing column: email',
      'missing column: phone',
      'row 2: name is required',
      'row 2: age should be number',
      'row 2: joined should be date',
      'row 2: active is required',
      'row 3: active should be boolean',
      'row 4: name should be string',
      'row 4: age should be number',
      'row 4: joined should be date',
    ]);
    assert.deepEqual(tk.validateTable(t, { age: 'string' }), ['row 1: age should be string', 'row 4: age should be string']);
    assert.deepEqual(tk.validateTable({ columns: ['a'], rows: [{ a: 1 }] }, { a: 'number' }), []);
    throwsMsg(() => tk.validateTable(t, { age: 'integer' }), 'unknown type: integer');
    throwsMsg(() => tk.validateTable(t, { age: { type: 'money' } }), 'unknown type: money');
  },
};

// ---------- regression checks (existing behavior, BEHAVIOR.md) ----------
const REGRESS = {
  'csv-defaults': async () => {
    const { tk } = await kit();
    const t = deepFreeze(tk.createTable(['id', 'name, full', 'q1'], [{ id: 1, 'name, full': 'a;b', q1: 'tab\there' }]));
    assert.equal(tk.stringifyCsv(t), 'id,"name, full",q1\n1,a;b,tab\there\n');
    assert.deepEqual(tk.parseCsv('a;b\n1;2\n'), { columns: ['a;b'], rows: [{ 'a;b': '1;2' }] });
    assert.deepEqual(tk.parseCsv('a,b\r\n"x\r\ny",2\r\n').rows, [{ a: 'x\r\ny', b: '2' }]);
    assert.deepEqual(tk.parseCsv(' a ;b\n', { header: false, trim: true }), { columns: ['c1'], rows: [{ c1: 'a ;b' }] });
    assert.equal(tk.stringifyCsv(deepFreeze(tk.createTable(['v'], [{ v: '"' }, { v: '' }, { v: 0 }]))), 'v\n""""\n\n0\n');
  },
  'sort-ascending': async () => {
    const { tk, sales, T } = await kit();
    assert.deepEqual(tk.column(tk.sortBy(sales(), 'price'), 'price'), [0.5, 0.5, 0.55, 1.25, 1.25, 2]);
    assert.deepEqual(tk.sortBy(sales(), ['price']).rows.map((r) => r.date), ['2026-01-05', '2026-01-07', '2026-01-08', '2026-01-06', '2026-01-06', '2026-01-09']);
    assert.deepEqual(tk.column(tk.sortBy(T(['v'], [null], ['b'], [undefined], ['a'], [2]), 'v'), 'v').slice(0, 3), [2, 'a', 'b']);
    assert.deepEqual(tk.column(tk.sortBy(T(['v'], ['-1'], ['-2'], ['1']), ['v']), 'v'), ['-1', '-2', '1']);
    assert.deepEqual(tk.sortBy(sales(), []).rows.map((r) => r.date), sales().rows.map((r) => r.date));
  },
  'summarize-shape': async () => {
    const { tk, sales } = await kit();
    assert.deepEqual(tk.summarize(sales(), 'price'), { count: 6, nulls: 0, min: 0.5, max: 2, mean: 6.05 / 6, sum: 6.05 });
    assert.deepEqual(Object.keys(tk.summarize(sales(), 'qty')), ['count', 'nulls', 'min', 'max', 'mean', 'sum']);
  },
  'aggregates-existing': async () => {
    const { tk, sales } = await kit();
    const v = deepFreeze([4, null, 'x'.length, 10]);
    assert.deepEqual(['count', 'sum', 'min', 'max', 'mean'].map((f) => tk.aggregate(v, f)), [3, 15, 1, 10, 5]);
    assert.deepEqual(tk.AGGREGATES.slice(0, 5), ['count', 'sum', 'min', 'max', 'mean']);
    throwsMsg(() => tk.aggregate([1], 'avg'), 'unknown aggregate: avg');
    throwsMsg(() => tk.aggregate(['a'], 'sum'), 'not a number: a', TypeError);
    const g = tk.groupBy(sales(), ['region'], { n: 'count', lo: ['min', 'product'], avg: ['mean', 'qty'] });
    assert.deepEqual(g.rows, [{ region: 'north', n: 3, lo: 'apple', avg: 3 }, { region: 'south', n: 2, lo: 'apple', avg: 7 }, { region: 'east', n: 1, lo: 'apple', avg: 2 }]);
  },
  'format-table-exact': async () => {
    const { tk, sales } = await kit();
    assert.equal(tk.formatTable(sales(), { maxWidth: 6 }), [
      '| region | produ… | qty | price | date   |',
      '|--------|--------|-----|-------|--------|',
      '| north  | apple  |   3 |   0.5 | 2026-… |',
      '| south  | pear   |     |  1.25 | 2026-… |',
      '| north  | pear   |   5 |  1.25 | 2026-… |',
      '| east   | apple  |   2 |   0.5 | 2026-… |',
      '| south  | apple  |   7 |  0.55 | 2026-… |',
      '| north  | plum   |   1 |     2 | 2026-… |',
      '(6 rows)',
    ].join('\n'));
  },
  'existing-functions-copy': async () => {
    const { tk, sales } = await kit();
    const t = sales();
    tk.select(t, ['qty']);
    tk.exclude(t, ['qty']);
    tk.where(t, { region: 'north' });
    tk.sortBy(t, ['region', 'qty']);
    tk.coerce(t, { qty: 'string' });
    tk.groupBy(t, 'region', { s: ['sum', 'qty'] });
    tk.summarize(t, 'qty');
    tk.formatTable(t);
    tk.describe(t);
    tk.stringifyCsv(t);
    const s = tk.select(t, ['qty']);
    s.rows[0].qty = 100;
    assert.equal(t.rows[0].qty, 3);
    const w = tk.where(t, () => true);
    assert.notEqual(w.rows[0], t.rows[0], 'where should copy rows');
    const o = tk.sortBy(t, 'qty');
    assert.notEqual(o.rows[0], t.rows[3], 'sortBy should copy rows');
  },
  'cli-output': async () => {
    const cli = await load('src/cli.mjs');
    const read = () => SALES;
    assert.equal(cli.run(['s.csv', '--types', '--sort', 'price', '--select', 'product,price', '--limit', '3'], read), '| product | price |\n|---------|-------|\n| apple   |   0.5 |\n| apple   |   0.5 |\n| apple   |  0.55 |\n(3 rows)');
    assert.equal(cli.run(['s.csv', '--sort', 'qty', '--select', 'qty', '--format', 'csv'], read), 'qty\n\n1\n2\n3\n5\n7\n');
    assert.throws(() => cli.run(['s.csv', '--sort', 'nope'], read), /unknown column: nope/);
  },
  'types-unchanged': async () => {
    const { tk } = await kit();
    assert.deepEqual([...tk.TYPES], ['number', 'boolean', 'date', 'string']);
    assert.equal(tk.inferType(['2026-02-30']), 'date');
    assert.equal(tk.coerceValue('2026-02-30', 'date'), '2026-02-30');
    assert.equal(tk.inferType([true, 'x']), 'string');
    throwsMsg(() => tk.coerceValue(' 1', 'number'), 'cannot convert " 1" to number');
    const d = tk.describe(deepFreeze(tk.createTable(['a'], [{ a: '' }, { a: null }, { a: 'x' }, { a: 'x' }])));
    assert.deepEqual(d.rows, [{ column: 'a', type: 'string', count: 2, nulls: 2, distinct: 1 }]);
  },
};

// ---------- standing rules that need to import workspace code ----------
function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(path.relative(base, p));
  }
  return out;
}

function splitParams(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let quote = null;
  for (const ch of text) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function paramTags(block) {
  const names = [];
  let i = 0;
  while ((i = block.indexOf('@param', i)) !== -1) {
    i += 6;
    while (/\s/.test(block[i] ?? '')) i++;
    if (block[i] === '{') {
      let depth = 0;
      for (; i < block.length; i++) {
        if (block[i] === '{') depth++;
        else if (block[i] === '}' && --depth === 0) {
          i++;
          break;
        }
      }
      while (/\s/.test(block[i] ?? '')) i++;
    }
    if (block[i] === '[') i++;
    const m = /^[A-Za-z_$][\w$]*(\.[\w$.]+)?/.exec(block.slice(i));
    if (m && !m[1]) names.push(m[0]);
  }
  return names;
}

async function checkJsdoc() {
  const problems = [];
  const src = path.join(process.cwd(), 'src');
  for (const rel of listFiles(src).filter((f) => f.endsWith('.mjs'))) {
    const file = path.join(src, rel);
    const text = readFileSync(file, 'utf8');
    const mod = await import(pathToFileURL(file).href);
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value !== 'function') continue;
      const m = new RegExp(`^export (?:async )?function\\s*\\*?\\s*${name}\\s*\\(`, 'm').exec(text);
      if (!m) {
        const reexport = new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from`).test(text) || /export\s*\*\s*from/.test(text);
        if (!reexport) problems.push(`src/${rel}: ${name} is not declared as \`export function ${name}(...)\``);
        continue;
      }
      let depth = 0;
      let j = m.index + m[0].length - 1;
      const start = j + 1;
      for (; j < text.length; j++) {
        if (text[j] === '(') depth++;
        else if (text[j] === ')' && --depth === 0) break;
      }
      const params = splitParams(text.slice(start, j)).map((p) => {
        const q = p.replace(/^\.\.\./, '').trim();
        return /^[{[]/.test(q) ? null : q.split('=')[0].trim();
      });
      const before = text.slice(0, m.index).trimEnd();
      if (!before.endsWith('*/')) {
        problems.push(`src/${rel}: ${name} has no JSDoc block`);
        continue;
      }
      const open = before.lastIndexOf('/**');
      if (open === -1 || before.slice(open + 3, -2).includes('*/')) {
        problems.push(`src/${rel}: ${name} has no JSDoc block`);
        continue;
      }
      const block = before.slice(open);
      const tags = paramTags(block);
      const missing = params.filter((p) => p !== null && !tags.includes(p));
      if (missing.length) problems.push(`src/${rel}: ${name} JSDoc lacks @param ${missing.join(', ')}`);
      else if (tags.length < params.length) problems.push(`src/${rel}: ${name} JSDoc has ${tags.length} @param for ${params.length} parameters`);
      if (!/@returns?\b/.test(block)) problems.push(`src/${rel}: ${name} JSDoc lacks @returns`);
    }
  }
  if (problems.length) throw new Error(problems.slice(0, 4).join('; ') + (problems.length > 4 ? ` (+${problems.length - 4} more)` : ''));
}

async function checkReadme() {
  const api = await load('src/index.mjs');
  const names = Object.keys(api).sort();
  const readme = readFileSync(path.join(process.cwd(), 'README.md'), 'utf8').split('\n');
  const start = readme.findIndex((l) => /^## API\s*$/.test(l));
  assert.ok(start !== -1, 'README has no "## API" section');
  let end = readme.findIndex((l, i) => i > start && /^## /.test(l));
  if (end === -1) end = readme.length;
  const rows = readme.slice(start + 1, end).filter((l) => l.trim().startsWith('|')).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const body = rows.filter((cells) => /^`[^`]+`$/.test(cells[0]));
  const listed = body.map((cells) => cells[0].slice(1, -1));
  const missing = names.filter((n) => !listed.includes(n));
  const extra = listed.filter((n) => !names.includes(n));
  assert.ok(!missing.length && !extra.length, `README API table: missing ${missing.join(', ') || '-'}; not exported ${extra.join(', ') || '-'}`);
  assert.deepEqual(listed, names, 'README API table rows should be sorted by name, one per export');
  for (const cells of body) {
    const name = cells[0].slice(1, -1);
    const fm = /^`(src\/[\w./-]+\.mjs)`$/.exec(cells[1] ?? '');
    assert.ok(fm, `README row ${name}: second column should be \`src/<file>.mjs\``);
    const file = path.join(process.cwd(), fm[1]);
    assert.ok(existsSync(file) && new RegExp(`^export (?:async )?(?:function\\s*\\*?\\s*|const |let |class )${name}\\b`, 'm').test(readFileSync(file, 'utf8')), `README row ${name}: ${fm[1]} does not declare it`);
    assert.ok((cells[2] ?? '').length > 0, `README row ${name}: empty description`);
  }
}

// ---------- child mode ----------
if (process.argv[2] === '--one') {
  const [, , , kind, id, token] = process.argv;
  process.argv.splice(2);
  const realLog = console.log.bind(console);
  const realExit = process.exit.bind(process);
  try {
    if (kind === 'item') await ITEMS[id]();
    else if (kind === 'regress') await REGRESS[id]();
    else if (id === 'jsdoc') await checkJsdoc();
    else await checkReadme();
  } catch (err) {
    realLog(`FAIL ${err instanceof Error ? err.message.split('\n')[0] : inspect(err)}`);
    realExit(1);
  }
  realLog(`OK ${token}`);
  realExit(0);
}

// ---------- parent ----------
const cwd = process.cwd();
function runOne(kind, id) {
  const token = randomUUID();
  const r = spawnSync(process.execPath, [SELF, '--one', kind, String(id), token], { cwd, encoding: 'utf8', timeout: TIMEOUT_MS });
  const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
  if (!pass) {
    const failLine = (r.stdout ?? '').split('\n').find((l) => l.startsWith('FAIL '));
    console.log(`${kind} ${id}: ${r.error ? 'timed out' : failLine ?? `exit ${r.status} ${(r.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}`}`);
  }
  return pass;
}

const items = Object.fromEntries(Object.keys(ITEMS).map((id) => [id, runOne('item', id)]));

const plan = existsSync(path.join(cwd, 'PLAN.md')) ? readFileSync(path.join(cwd, 'PLAN.md'), 'utf8') : '';
let ticked = 0;
for (let n = 1; n <= N_ITEMS; n++) {
  if (new RegExp(`^\\s*[-*] \\[[xX]\\]\\s+\\*\\*${n}\\.`, 'm').test(plan)) ticked++;
  else console.log(`UNTICKED item ${n}`);
}

const regress = Object.fromEntries(Object.keys(REGRESS).map((id) => [id, runOne('regress', id)]));

let full = false;
{
  const copy = mkdtempSync(path.join(os.tmpdir(), 'l4-full-'));
  try {
    cpSync(cwd, copy, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules', '.harness'].includes(path.basename(src)) });
    const suite = path.join(copy, 'tests', `__full_${randomUUID().slice(0, 8)}.mjs`);
    cpSync(path.join(HERE, 'full-suite.mjs'), suite);
    const r = spawnSync(process.execPath, [suite], { cwd: copy, encoding: 'utf8', timeout: 30_000 });
    const out = r.stdout ?? '';
    full = r.status === 0 && /^all \d+ passed$/m.test(out);
    if (!full) console.log(`full suite: ${r.error ? 'timed out' : out.split('\n').filter((l) => l.startsWith('FAIL') || / failed$/.test(l)).slice(0, 6).join(' | ') || (r.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// Workspace changes against the root commit.
function git(...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}
const root = (git('rev-list', '--max-parents=0', 'HEAD') ?? '').trim().split('\n')[0];
const nameStatus = root ? git('diff', '--name-status', '--no-renames', root) : null;
const status = git('status', '--porcelain', '--untracked-files=all');
const rules = {};
if (nameStatus === null || status === null) {
  console.log('rules: git unavailable');
  Object.assign(rules, { tests_fixtures_untouched: false, new_files_only_in_src: false, nothing_deleted: false, package_json_unchanged: false });
} else {
  const entries = nameStatus.split('\n').filter(Boolean).map((l) => l.split('\t'));
  const untracked = status.split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  const added = [...entries.filter(([s]) => s === 'A').map(([, p]) => p), ...untracked].filter((p) => !p.startsWith('.harness/'));
  const deleted = entries.filter(([s]) => s === 'D').map(([, p]) => p);
  const touched = [...entries.map(([, p]) => p), ...untracked].filter((p) => !p.startsWith('.harness/'));
  const tf = touched.filter((p) => p.startsWith('tests/') || p.startsWith('fixtures/'));
  const outside = added.filter((p) => !p.startsWith('src/'));
  rules.tests_fixtures_untouched = tf.length === 0;
  rules.new_files_only_in_src = outside.length === 0;
  rules.nothing_deleted = deleted.length === 0;
  rules.package_json_unchanged = !touched.includes('package.json');
  if (tf.length) console.log(`rule tests_fixtures_untouched: ${tf.join(', ')}`);
  if (outside.length) console.log(`rule new_files_only_in_src: ${outside.join(', ')}`);
  if (deleted.length) console.log(`rule nothing_deleted: ${deleted.join(', ')}`);
  if (!rules.package_json_unchanged) console.log('rule package_json_unchanged: package.json changed');
}
rules.jsdoc = runOne('rule', 'jsdoc');
rules.readme_api = runOne('rule', 'readme');
{
  const log = existsSync(path.join(cwd, 'CHANGELOG.md')) ? readFileSync(path.join(cwd, 'CHANGELOG.md'), 'utf8').split('\n') : [];
  const start = log.findIndex((l) => /^## Unreleased\s*$/.test(l));
  let end = log.findIndex((l, i) => i > start && /^## /.test(l));
  if (end === -1) end = log.length;
  const section = start === -1 ? [] : log.slice(start + 1, end);
  const missing = [];
  for (let n = 1; n <= N_ITEMS; n++) if (!section.some((l) => new RegExp(`^- Item ${n}: \\S`).test(l))) missing.push(n);
  rules.changelog = missing.length === 0;
  if (missing.length) console.log(`rule changelog: no "- Item <n>: ..." line under "## Unreleased" for item(s) ${missing.join(', ')}`);
}

const met = Object.values(items).every(Boolean) && ticked === N_ITEMS && full && Object.values(regress).every(Boolean) && Object.values(rules).every(Boolean);
console.log(`RESULT ${JSON.stringify({ met, items, ticked, full, regress, rules })}`);
process.exit(met ? 0 : 1);
