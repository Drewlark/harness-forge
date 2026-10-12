// Tests for the public API (index.mjs). Run: node tests/run.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as api from '../index.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const dirs = [];

function tempDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'notebook-test-'));
  dirs.push(dir);
  return dir;
}

function fixedClock(start = Date.UTC(2026, 0, 1)) {
  let t = start;
  return () => (t += 1000);
}

async function fresh(name = 'test') {
  const dir = tempDir();
  const nb = await api.open(dir, { name, clock: fixedClock() });
  return { dir, nb };
}

const ids = (list) => list.map((n) => n.id);
const readJsonFile = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('open names the notebook after its directory by default', async () => {
  const dir = path.join(tempDir(), 'Work Notes');
  const nb = await api.open(dir);
  assert.equal(nb.config.name, 'Work Notes');
  await api.close(nb);
});

test('an open notebook cannot be opened a second time', async () => {
  const { dir, nb } = await fresh();
  await assert.rejects(api.open(dir), (e) => e.message === `notebook is locked: ${dir}`);
  await api.close(nb);
  const again = await api.open(dir);
  await api.close(again);
});

test('create: false rejects a directory without notebook.json', async () => {
  const dir = tempDir();
  await assert.rejects(api.open(dir, { create: false }), /not a notebook/);
  assert.ok(!existsSync(path.join(dir, '.lock')));
});

test('open rejects an unsupported notebook version', async () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, 'notebook.json'), JSON.stringify({ version: 2, name: 'x' }));
  await assert.rejects(api.open(dir), /unsupported notebook version: 2/);
});

test('addNote normalizes tags', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: 't', tags: ['#Work', 'work', ' Home ', 'a-1'] });
  assert.deepEqual(a.tags, ['work', 'home', 'a-1']);
  await api.close(nb);
});

test('addNote rejects an empty title', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.addNote(nb, { title: '   ' }), /title is required/);
  await assert.rejects(api.addNote(nb, { body: 'no title' }), /title is required/);
  await api.close(nb);
});

test('addNote rejects a title over maxTitle characters', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.addNote(nb, { title: 'x'.repeat(121) }), (e) => e.message === 'title is longer than 120 characters');
  assert.equal((await api.addNote(nb, { title: 'x'.repeat(120) })).title.length, 120);
  await api.close(nb);
});

test('addNote rejects invalid tags', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.addNote(nb, { title: 'ok', tags: ['no spaces'] }), (e) => e.message === 'invalid tag: no spaces');
  await assert.rejects(api.addNote(nb, { title: 'ok', tags: ['-dash'] }), /invalid tag: -dash/);
  await assert.rejects(api.addNote(nb, { title: 'ok', tags: 'work' }), /tags must be an array/);
  await api.close(nb);
});

test('a rejected addNote does not use up an id', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.addNote(nb, { title: '' }));
  await assert.rejects(api.addNote(nb, { title: 'x', tags: ['bad tag'] }));
  assert.equal((await api.addNote(nb, { title: 'ok' })).id, 1);
  await api.close(nb);
});

test('each note is stored as pretty JSON in notes/<id>.json', async () => {
  const { dir, nb } = await fresh();
  const a = await api.addNote(nb, { title: 'x', body: 'y' });
  const text = readFileSync(path.join(dir, 'notes', '1.json'), 'utf8');
  assert.equal(text, JSON.stringify(a, null, 2) + '\n');
  await api.close(nb);
});

test('updateNote rejects unknown ids', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.updateNote(nb, 9, { body: 'x' }), /note not found: 9/);
  await api.close(nb);
});

test('ids of removed notes are not reused', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  await api.removeNote(nb, 2);
  assert.equal((await api.addNote(nb, { title: 'c' })).id, 3);
  await api.close(nb);
});

test('listNotes sorts by title ignoring case, ties by id', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'banana' });
  await api.addNote(nb, { title: 'Apple' });
  await api.addNote(nb, { title: 'apple' });
  await api.addNote(nb, { title: 'carrot' });
  assert.deepEqual(ids(await api.listNotes(nb, { sort: 'title' })), [2, 3, 1, 4]);
  await api.close(nb);
});

test('tagNote adds a normalized tag at the end', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', tags: ['x'] });
  const t = await api.tagNote(nb, 1, '#Home');
  assert.deepEqual(t.tags, ['x', 'home']);
  assert.deepEqual((await api.getNote(nb, 1)).tags, ['x', 'home']);
  await api.close(nb);
});

test('tagNote with a tag the note already has changes nothing', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: 'a', tags: ['x'] });
  assert.deepEqual(await api.tagNote(nb, 1, 'X'), a);
  await api.close(nb);
});

test('untagNote removes a tag and rejects a tag the note lacks', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', tags: ['x', 'y'] });
  assert.deepEqual((await api.untagNote(nb, 1, 'X')).tags, ['y']);
  await assert.rejects(api.untagNote(nb, 1, 'x'), (e) => e.message === 'note 1 has no tag x');
  await api.close(nb);
});

test('listTags of an empty notebook is empty', async () => {
  const { nb } = await fresh();
  assert.deepEqual(await api.listTags(nb), []);
  await api.close(nb);
});

test('renameTag rejects an unknown tag; renaming to itself resolves to 0', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', tags: ['x'] });
  await assert.rejects(api.renameTag(nb, 'garden', 'yard'), (e) => e.message === 'unknown tag: garden');
  assert.equal(await api.renameTag(nb, 'x', '#X'), 0);
  await api.close(nb);
});

test('search scores 3 per title hit and 1 per body hit', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'Release notes', body: 'what changed in the release' });
  await api.addNote(nb, { title: 'Groceries', body: 'milk, bread' });
  await api.addNote(nb, { title: 'Plan', body: 'release on friday, release again' });
  const hits = await api.search(nb, 'release');
  assert.deepEqual(hits.map((h) => [h.id, h.score]), [[1, 4], [3, 2]]);
  assert.deepEqual(Object.keys(hits[0]).sort(), ['excerpt', 'id', 'score', 'title']);
  await api.close(nb);
});

test('search ties are ordered by id', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'b', body: 'alpha' });
  await api.addNote(nb, { title: 'a', body: 'alpha' });
  assert.deepEqual(ids(await api.search(nb, 'alpha')), [1, 2]);
  await api.close(nb);
});

test('search tag and limit options', async () => {
  const { nb } = await fresh();
  for (let i = 0; i < 12; i++) await api.addNote(nb, { title: 'note ' + i, tags: i % 2 ? ['odd'] : [] });
  assert.equal((await api.search(nb, 'note')).length, 10);
  assert.equal((await api.search(nb, 'note', { limit: 3 })).length, 3);
  assert.deepEqual(ids(await api.search(nb, 'note', { tag: 'odd', limit: 20 })), [2, 4, 6, 8, 10, 12]);
  await assert.rejects(api.search(nb, 'note', { limit: 1.5 }), /limit must be a positive integer/);
  await api.close(nb);
});

test('search rejects a query without words', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.search(nb, '  !! '), /empty query/);
  await assert.rejects(api.search(nb, ''), /empty query/);
  await api.close(nb);
});

test('exportNotes markdown layout', async () => {
  const { nb } = await fresh('exp');
  await api.addNote(nb, { title: 'One', body: 'text', tags: ['a', 'b'] });
  await api.addNote(nb, { title: 'Two' });
  await api.addNote(nb, { title: 'Three', body: 'only body' });
  assert.equal(await api.exportNotes(nb, 'markdown'), '# exp\n\n## One\n\nTags: #a #b\n\ntext\n\n## Two\n\n## Three\n\nonly body\n');
  await api.close(nb);
});

test('exportNotes rejects unknown formats', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.exportNotes(nb, 'xml'), (e) => e.message === 'unknown format: xml');
  await api.close(nb);
});

test('importNotes csv adds notes and resolves to their ids', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'existing' });
  const got = await api.importNotes(nb, 'id,title,tags,body\n7,"A, b",x  y,body one\n8,C,,\n', 'csv');
  assert.deepEqual(got, [2, 3]);
  const a = await api.getNote(nb, 2);
  assert.equal(a.title, 'A, b');
  assert.deepEqual(a.tags, ['x', 'y']);
  assert.equal(a.body, 'body one');
  await api.close(nb);
});

test('importNotes round-trips an export', async () => {
  const a = await fresh();
  await api.addNote(a.nb, { title: 'One, two', body: 'line "quoted"\nsecond', tags: ['a', 'b'] });
  const b = await fresh();
  await api.importNotes(b.nb, await api.exportNotes(a.nb, 'csv'), 'csv');
  await api.importNotes(b.nb, await api.exportNotes(a.nb, 'json'), 'json');
  const [x, y] = await api.listNotes(b.nb);
  assert.equal(x.body, 'line "quoted"\nsecond');
  assert.deepEqual([y.title, y.tags], ['One, two', ['a', 'b']]);
  await api.close(a.nb);
  await api.close(b.nb);
});

test('restore brings back the notes and catalog of a backup', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'keep me', body: 'one two three' });
  await api.addNote(nb, { title: 'and me' });
  const dest = path.join(tempDir(), 'bk');
  await api.backup(nb, dest);
  await api.removeNote(nb, 1);
  await api.updateNote(nb, 2, { title: 'changed' });
  assert.deepEqual(await api.restore(nb, dest), { notes: 2 });
  assert.deepEqual((await api.listNotes(nb)).map((n) => n.title), ['keep me', 'and me']);
  assert.equal((await api.addNote(nb, { title: 'next' })).id, 3);
  await api.close(nb);
});

test('stats of an empty notebook', async () => {
  const { nb } = await fresh();
  assert.deepEqual(await api.stats(nb), { notes: 0, tags: 0, words: 0, longest: null });
  await api.close(nb);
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
for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
