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

// ---- cases ----
test('open creates notebook.json, notes/ and a lock file', async () => {
  const { dir, nb } = await fresh();
  assert.ok(existsSync(path.join(dir, 'notebook.json')));
  assert.ok(existsSync(path.join(dir, 'notes')));
  assert.ok(existsSync(path.join(dir, '.lock')));
  await api.close(nb);
});

test('open names the notebook after its directory by default', async () => {
  const dir = path.join(tempDir(), 'Work Notes');
  const nb = await api.open(dir);
  assert.equal(nb.config.name, 'Work Notes');
  await api.close(nb);
});

test('the name option only applies when the notebook is created', async () => {
  const { dir, nb } = await fresh('first');
  await api.close(nb);
  const again = await api.open(dir, { name: 'second' });
  assert.equal(again.config.name, 'first');
  await api.close(again);
});

test('notebook.json holds the default settings', async () => {
  const { dir, nb } = await fresh('demo');
  assert.deepEqual(readJsonFile(path.join(dir, 'notebook.json')), { version: 1, name: 'demo', maxTitle: 120, defaultFormat: 'json' });
  await api.close(nb);
});

test('close removes the lock and closing twice is fine', async () => {
  const { dir, nb } = await fresh();
  await api.close(nb);
  assert.ok(!existsSync(path.join(dir, '.lock')));
  assert.equal(await api.close(nb), undefined);
});

test('an open notebook cannot be opened a second time', async () => {
  const { dir, nb } = await fresh();
  await assert.rejects(api.open(dir), (e) => e.message === `notebook is locked: ${dir}`);
  await api.close(nb);
  const again = await api.open(dir);
  await api.close(again);
});

test('create: false rejects a missing directory', async () => {
  const dir = path.join(tempDir(), 'missing');
  await assert.rejects(api.open(dir, { create: false }), (e) => e.message === `not a notebook: ${dir}`);
  assert.ok(!existsSync(dir));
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

test('open checks dir and clock', async () => {
  await assert.rejects(api.open(''), /dir is required/);
  await assert.rejects(api.open(tempDir(), { clock: 5 }), /clock must be a function/);
});

test('ids continue after closing and reopening', async () => {
  const { dir, nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  await api.close(nb);
  const again = await api.open(dir);
  assert.equal((await api.addNote(again, { title: 'c' })).id, 3);
  assert.deepEqual((await api.listNotes(again)).map((n) => n.title), ['a', 'b', 'c']);
  await api.close(again);
});

test('operations on a closed notebook reject', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.close(nb);
  for (const p of [api.addNote(nb, { title: 'x' }), api.getNote(nb, 1), api.listNotes(nb), api.listTags(nb), api.search(nb, 'a'), api.exportNotes(nb), api.stats(nb), api.verify(nb)]) {
    await assert.rejects(p, /notebook is closed/);
  }
});

test('addNote resolves to the stored note', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: 'First', body: 'hello', tags: ['work'] });
  assert.deepEqual(a, { id: 1, title: 'First', body: 'hello', tags: ['work'], created: '2026-01-01T00:00:01.000Z', updated: '2026-01-01T00:00:01.000Z' });
  assert.equal((await api.addNote(nb, { title: 'Second' })).id, 2);
  await api.close(nb);
});

test('addNote trims the title and fills in body and tags', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: '   Spaced out   ' });
  assert.equal(a.title, 'Spaced out');
  assert.equal(a.body, '');
  assert.deepEqual(a.tags, []);
  await api.close(nb);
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

test('addNote rejects unknown fields and non-objects', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.addNote(nb, { title: 'ok', colour: 'red' }), /unknown field: colour/);
  await assert.rejects(api.addNote(nb, 'just a string'), /note must be an object/);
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

test('getNote resolves to the note and rejects unknown ids', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: 'x' });
  assert.deepEqual(await api.getNote(nb, 1), a);
  await assert.rejects(api.getNote(nb, 2), (e) => e.message === 'note not found: 2');
  await api.close(nb);
});

test('updateNote changes only the given fields', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: 'One', body: 'b1', tags: ['x'] });
  const u = await api.updateNote(nb, 1, { body: 'changed' });
  assert.equal(u.title, 'One');
  assert.equal(u.body, 'changed');
  assert.deepEqual(u.tags, ['x']);
  assert.equal(u.created, a.created);
  assert.ok(u.updated > a.updated);
  assert.deepEqual(await api.getNote(nb, 1), u);
  await api.close(nb);
});

test('updateNote validates the patch', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'One' });
  await assert.rejects(api.updateNote(nb, 1, { title: '' }), /title is required/);
  await assert.rejects(api.updateNote(nb, 1, { tags: ['a b'] }), /invalid tag/);
  await assert.rejects(api.updateNote(nb, 1, { id: 5 }), /unknown field: id/);
  await assert.rejects(api.updateNote(nb, 1, null), /patch must be an object/);
  assert.equal((await api.getNote(nb, 1)).title, 'One');
  await api.close(nb);
});

test('updateNote rejects unknown ids', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.updateNote(nb, 9, { body: 'x' }), /note not found: 9/);
  await api.close(nb);
});

test('removeNote deletes the note and resolves to its id', async () => {
  const { dir, nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  assert.equal(await api.removeNote(nb, 2), 2);
  assert.ok(!existsSync(path.join(dir, 'notes', '2.json')));
  await assert.rejects(api.getNote(nb, 2), /note not found: 2/);
  await assert.rejects(api.removeNote(nb, 2), /note not found: 2/);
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

test('listNotes returns full notes in id order', async () => {
  const { nb } = await fresh();
  const a = await api.addNote(nb, { title: 'b', body: 'x' });
  const b = await api.addNote(nb, { title: 'a' });
  assert.deepEqual(await api.listNotes(nb), [a, b]);
  assert.deepEqual(await api.listNotes(nb, {}), [a, b]);
  await api.close(nb);
});

test('listNotes filters by tag, ignoring case and a leading #', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', tags: ['fruit'] });
  await api.addNote(nb, { title: 'b', tags: ['veg'] });
  await api.addNote(nb, { title: 'c', tags: ['veg', 'fruit'] });
  assert.deepEqual(ids(await api.listNotes(nb, { tag: 'FRUIT' })), [1, 3]);
  assert.deepEqual(ids(await api.listNotes(nb, { tag: '#veg' })), [2, 3]);
  assert.deepEqual(await api.listNotes(nb, { tag: 'meat' }), []);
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

test('listNotes sorts by updated, newest first', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  await api.addNote(nb, { title: 'c' });
  await api.updateNote(nb, 1, { body: 'x' });
  assert.deepEqual(ids(await api.listNotes(nb, { sort: 'updated' })), [1, 3, 2]);
  await api.close(nb);
});

test('listNotes applies limit after sorting and checks its options', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'b' });
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'c' });
  assert.deepEqual(ids(await api.listNotes(nb, { sort: 'title', limit: 2 })), [2, 1]);
  await assert.rejects(api.listNotes(nb, { limit: 0 }), /limit must be a positive integer/);
  await assert.rejects(api.listNotes(nb, { sort: 'size' }), /unknown sort: size/);
  await assert.rejects(api.listNotes(nb, { tag: 'a b' }), /invalid tag/);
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

test('tagNote and untagNote reject unknown notes and bad tags', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await assert.rejects(api.tagNote(nb, 5, 'x'), /note not found: 5/);
  await assert.rejects(api.untagNote(nb, 5, 'x'), /note not found: 5/);
  await assert.rejects(api.tagNote(nb, 1, 'two words'), /invalid tag: two words/);
  await api.close(nb);
});

test('listTags counts notes per tag, most used first then by name', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', tags: ['work', 'b'] });
  await api.addNote(nb, { title: 'b', tags: ['home', 'work'] });
  await api.addNote(nb, { title: 'c', tags: ['a'] });
  assert.deepEqual(await api.listTags(nb), [{ tag: 'work', count: 2 }, { tag: 'a', count: 1 }, { tag: 'b', count: 1 }, { tag: 'home', count: 1 }]);
  await api.close(nb);
});

test('listTags of an empty notebook is empty', async () => {
  const { nb } = await fresh();
  assert.deepEqual(await api.listTags(nb), []);
  await api.close(nb);
});

test('renameTag renames everywhere and merges duplicates', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', tags: ['home', 'x'] });
  await api.addNote(nb, { title: 'b', tags: ['house', 'home'] });
  await api.addNote(nb, { title: 'c', tags: ['x'] });
  assert.equal(await api.renameTag(nb, 'HOME', 'house'), 2);
  assert.deepEqual((await api.getNote(nb, 1)).tags, ['house', 'x']);
  assert.deepEqual((await api.getNote(nb, 2)).tags, ['house']);
  assert.deepEqual(await api.listTags(nb), [{ tag: 'house', count: 2 }, { tag: 'x', count: 2 }]);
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

test('search needs every query word', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'x', body: 'release bread' });
  await api.addNote(nb, { title: 'y', body: 'release' });
  assert.deepEqual(ids(await api.search(nb, 'release bread')), [1]);
  assert.deepEqual(await api.search(nb, 'release cheese'), []);
  await api.close(nb);
});

test('search ignores case and punctuation and counts a repeated query word once', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'x', body: 'Hello, hello world!' });
  const [hit] = await api.search(nb, 'HELLO hello?!');
  assert.equal(hit.score, 2);
  await api.close(nb);
});

test('search excerpts collapse whitespace and cut at 60 characters', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'short', body: 'one\n\n  two   three' });
  await api.addNote(nb, { title: 'long', body: 'word '.repeat(30) });
  const hits = await api.search(nb, 'short');
  assert.equal(hits[0].excerpt, 'one two three');
  const [long] = await api.search(nb, 'long');
  assert.equal(long.excerpt, 'word '.repeat(12).trimEnd() + '...');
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

test('exportNotes json has the notebook name and id, title, body, tags', async () => {
  const { nb } = await fresh('exp');
  await api.addNote(nb, { title: 'a', body: 'b', tags: ['t'] });
  const text = await api.exportNotes(nb, 'json');
  assert.ok(text.endsWith('}\n'));
  assert.deepEqual(JSON.parse(text), { notebook: 'exp', notes: [{ id: 1, title: 'a', body: 'b', tags: ['t'] }] });
  await api.close(nb);
});

test('exportNotes defaults to the notebook defaultFormat', async () => {
  const { nb } = await fresh('exp');
  await api.addNote(nb, { title: 'a' });
  assert.equal(await api.exportNotes(nb), await api.exportNotes(nb, 'json'));
  await api.close(nb);
});

test('exportNotes csv quotes fields that need it', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'One, two', body: 'line "quoted"', tags: ['a', 'b'] });
  await api.addNote(nb, { title: 'Three' });
  assert.equal(await api.exportNotes(nb, 'csv'), 'id,title,tags,body\n1,"One, two",a b,"line ""quoted"""\n2,Three,,\n');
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

test('importNotes json', async () => {
  const { nb } = await fresh();
  const got = await api.importNotes(nb, JSON.stringify({ notes: [{ title: 'a', tags: ['T'] }, { title: 'b', body: 'x' }] }), 'json');
  assert.deepEqual(got, [1, 2]);
  assert.deepEqual((await api.getNote(nb, 1)).tags, ['t']);
  assert.equal((await api.getNote(nb, 2)).body, 'x');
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

test('importNotes rejects bad input', async () => {
  const { nb } = await fresh();
  await assert.rejects(api.importNotes(nb, '# x\n', 'markdown'), /cannot import markdown/);
  await assert.rejects(api.importNotes(nb, 'a,b\n1,2\n', 'csv'), /CSV import needs the header id,title,tags,body/);
  await assert.rejects(api.importNotes(nb, '{oops', 'json'), /invalid JSON import/);
  await assert.rejects(api.importNotes(nb, '{}', 'json'), /JSON import needs a "notes" array/);
  await assert.rejects(api.importNotes(nb, '', 'yaml'), /unknown format: yaml/);
  await api.close(nb);
});

test('importNotes names the first bad item', async () => {
  const { nb } = await fresh();
  const text = JSON.stringify({ notes: [{ title: 'ok' }, { title: 'ok2' }, { title: '' }] });
  await assert.rejects(api.importNotes(nb, text, 'json'), (e) => e.message === 'import item 3: title is required');
  await api.close(nb);
});

test('backup copies the notebook and writes a manifest', async () => {
  const { nb } = await fresh('bk');
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  await api.removeNote(nb, 1);
  const dest = path.join(tempDir(), 'deep', 'bk');
  assert.deepEqual(await api.backup(nb, dest), { notes: 1 });
  assert.deepEqual(readJsonFile(path.join(dest, 'MANIFEST.json')), { name: 'bk', notes: 1, ids: [2] });
  for (const f of ['notebook.json', 'catalog.json', 'journal.log', 'notes/2.json']) assert.ok(existsSync(path.join(dest, f)), f);
  assert.ok(!existsSync(path.join(dest, 'notes', '1.json')));
  await api.close(nb);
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

test('restore rejects a directory that is not a backup', async () => {
  const { nb } = await fresh();
  const dir = tempDir();
  await assert.rejects(api.restore(nb, dir), (e) => e.message === `not a backup: ${dir}`);
  await api.close(nb);
});

test('restore is recorded in the journal', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  const dest = path.join(tempDir(), 'bk');
  await api.backup(nb, dest);
  await api.restore(nb, dest);
  const events = await api.history(nb);
  assert.deepEqual(events.map((e) => [e.type, e.id]), [['add', 1], ['restore', null]]);
  await api.close(nb);
});

test('stats of an empty notebook', async () => {
  const { nb } = await fresh();
  assert.deepEqual(await api.stats(nb), { notes: 0, tags: 0, words: 0, longest: null });
  await api.close(nb);
});

test('stats counts notes, distinct tags and body words', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a', body: 'one two three', tags: ['x'] });
  await api.addNote(nb, { title: 'b', body: 'four, five-six!', tags: ['x', 'y'] });
  await api.addNote(nb, { title: 'c', body: '' });
  assert.deepEqual(await api.stats(nb), { notes: 3, tags: 2, words: 6, longest: { id: 1, words: 3 } });
  await api.close(nb);
});

test('verify finds orphan files, missing files and title mismatches', async () => {
  const { dir, nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  await api.addNote(nb, { title: 'c' });
  assert.deepEqual(await api.verify(nb), []);
  writeFileSync(path.join(dir, 'notes', '9.json'), '{}');
  writeFileSync(path.join(dir, 'notes', 'readme.txt'), 'ignored');
  unlinkSync(path.join(dir, 'notes', '1.json'));
  const c = readJsonFile(path.join(dir, 'notes', '3.json'));
  writeFileSync(path.join(dir, 'notes', '3.json'), JSON.stringify({ ...c, title: 'other' }));
  assert.deepEqual(await api.verify(nb), ['missing file for note 1', 'orphan file 9.json', 'title mismatch for note 3']);
  await api.close(nb);
});

test('history lists every change in order', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.updateNote(nb, 1, { body: 'x' });
  await api.tagNote(nb, 1, 'x');
  await api.untagNote(nb, 1, 'x');
  await api.tagNote(nb, 1, 'y');
  await api.renameTag(nb, 'y', 'z');
  await api.removeNote(nb, 1);
  const events = await api.history(nb);
  assert.deepEqual(events.map((e) => [e.type, e.id]), [['add', 1], ['update', 1], ['tag', 1], ['untag', 1], ['tag', 1], ['rename-tag', null], ['remove', 1]]);
  assert.equal(events[0].at, '2026-01-01T00:00:02.000Z');
  await api.close(nb);
});

test('history filters by type, id and limit', async () => {
  const { nb } = await fresh();
  await api.addNote(nb, { title: 'a' });
  await api.addNote(nb, { title: 'b' });
  await api.updateNote(nb, 1, { body: 'x' });
  await api.updateNote(nb, 2, { body: 'x' });
  assert.deepEqual((await api.history(nb, { type: 'update' })).map((e) => e.id), [1, 2]);
  assert.deepEqual((await api.history(nb, { id: 2 })).map((e) => e.type), ['add', 'update']);
  assert.deepEqual((await api.history(nb, { limit: 2 })).map((e) => [e.type, e.id]), [['update', 1], ['update', 2]]);
  await assert.rejects(api.history(nb, { limit: -1 }), /limit must be a positive integer/);
  await api.close(nb);
});

test('history of a new notebook is empty', async () => {
  const { nb } = await fresh();
  assert.deepEqual(await api.history(nb), []);
  await api.close(nb);
});

test('VERSION and FORMATS', () => {
  assert.equal(api.VERSION, '2.3.0');
  assert.deepEqual([...api.FORMATS], ['json', 'csv', 'markdown']);
  assert.ok(Object.isFrozen(api.FORMATS));
});

test('slugify', () => {
  assert.equal(api.slugify('Hello, World!'), 'hello-world');
  assert.equal(api.slugify('  2026 -- Plans  '), '2026-plans');
  assert.equal(api.slugify(''), '');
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
for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
