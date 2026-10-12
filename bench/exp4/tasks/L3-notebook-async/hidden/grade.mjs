// Grader for L3-notebook-async. Run with the workspace as cwd: node grade.mjs <final-message-file>
//
// Met when all of these hold:
//  - full:      the full suite of existing behavior (hidden/full-suite.mjs, of which files/tests/run.mjs
//               is a 40% subset) passes against a copy of the workspace;
//  - regress:   the regression checks below (behavior described in BEHAVIOR.md) pass;
//  - internal:  every function under src/ that took a trailing `cb` returns a Promise and works;
//  - api:       index.mjs exports the same names, function lengths and constant values;
//  - text:      index.mjs and src/**/*.mjs have no `cb`/`callback` word, no mini-async import, no
//               process.nextTick/setImmediate, no import of node:fs (only node:fs/promises);
//  - limits:    nothing under tests/ or vendor/ and not package.json changed since the root commit.
// Every check that runs workspace code runs in its own child process with a timeout.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const ITEM_TIMEOUT_MS = 15_000;

// ---------- helpers used inside child processes ----------
const load = (rel) => import(pathToFileURL(path.join(process.cwd(), rel)).href);
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'l3-grade-'));
function clock(start = Date.UTC(2026, 0, 1)) {
  let t = start;
  return () => (t += 1000);
}
function P(value, label) {
  assert.ok(value instanceof Promise, `${label} should return a Promise, got ${inspect(value)}`);
  return value;
}
async function rejectsWith(promiseOrThrow, re, label) {
  let p;
  try {
    p = promiseOrThrow();
  } catch (e) {
    throw new Error(`${label}: threw synchronously (${e.message}) instead of returning a rejected Promise`);
  }
  assert.ok(p instanceof Promise, `${label}: should return a Promise`);
  await assert.rejects(p, re, label);
}

// ---------- regression checks (all described in BEHAVIOR.md) ----------
const REGRESS = {
  'open-releases-lock-on-failure': async () => {
    const api = await load('index.mjs');
    const dir = tmp();
    const nb = await api.open(dir, { clock: clock() });
    await api.addNote(nb, { title: 'a' });
    await api.close(nb);
    writeFileSync(path.join(dir, 'catalog.json'), '{"nextId": "x", "entries": {}}');
    await assert.rejects(api.open(dir), /corrupt catalog/);
    assert.ok(!existsSync(path.join(dir, '.lock')), 'lock left behind after a failed open (corrupt catalog)');
    writeFileSync(path.join(dir, 'catalog.json'), 'not json');
    await assert.rejects(api.open(dir), /invalid JSON in catalog\.json/);
    assert.ok(!existsSync(path.join(dir, '.lock')), 'lock left behind after a failed open (invalid JSON)');
  },
  'import-all-or-nothing': async () => {
    const api = await load('index.mjs');
    const dir = tmp();
    const nb = await api.open(dir, { clock: clock() });
    const text = JSON.stringify({ notes: [{ title: 'ok' }, { title: 'fine', tags: ['t'] }, { title: 'bad', tags: ['a b'] }] });
    await assert.rejects(api.importNotes(nb, text, 'json'), (e) => e.message === 'import item 3: invalid tag: a b');
    assert.deepEqual(await api.listNotes(nb), [], 'a failed import added notes');
    assert.deepEqual(readdirSync(path.join(dir, 'notes')), [], 'a failed import wrote note files');
    assert.deepEqual(await api.history(nb), [], 'a failed import wrote journal events');
    assert.equal((await api.addNote(nb, { title: 'x' })).id, 1, 'a failed import used up ids');
    const csv = 'id,title,tags,body\n1,a,,\n2,,,\n';
    await assert.rejects(api.importNotes(nb, csv, 'csv'), (e) => e.message === 'import item 2: title is required');
    assert.equal((await api.listNotes(nb)).length, 1);
    await api.close(nb);
  },
  'tag-noop-writes-nothing': async () => {
    const api = await load('index.mjs');
    const dir = tmp();
    const nb = await api.open(dir, { clock: clock() });
    const a = await api.addNote(nb, { title: 'a', tags: ['x'] });
    const before = readFileSync(path.join(dir, 'notes', '1.json'), 'utf8');
    const got = await api.tagNote(nb, 1, '#X');
    assert.deepEqual(got, a);
    assert.equal(readFileSync(path.join(dir, 'notes', '1.json'), 'utf8'), before, 'note file rewritten');
    assert.deepEqual((await api.history(nb)).map((e) => e.type), ['add'], 'journal event written for a no-op tag');
    await api.close(nb);
  },
  'rename-tag-one-event-one-timestamp': async () => {
    const api = await load('index.mjs');
    const dir = tmp();
    const nb = await api.open(dir, { clock: clock() });
    await api.addNote(nb, { title: 'a', tags: ['old'] });
    await api.addNote(nb, { title: 'b', tags: ['keep'] });
    await api.addNote(nb, { title: 'c', tags: ['old', 'new'] });
    assert.equal(await api.renameTag(nb, 'old', 'new'), 2);
    const [a, b, c] = await api.listNotes(nb);
    assert.equal(a.updated, c.updated, 'renamed notes should share one updated time');
    assert.notEqual(b.updated, a.updated);
    const events = (await api.history(nb)).filter((e) => e.type !== 'add');
    assert.deepEqual(events.map((e) => [e.type, e.id]), [['rename-tag', null]]);
    await api.close(nb);
    const again = await api.open(dir);
    assert.deepEqual(await api.listTags(again), [{ tag: 'new', count: 2 }, { tag: 'keep', count: 1 }]);
    await api.close(again);
  },
  'errors-are-rejections': async () => {
    const api = await load('index.mjs');
    await rejectsWith(() => api.open(''), /dir is required/, 'open("")');
    await rejectsWith(() => api.open(tmp(), { clock: 'x' }), /clock must be a function/, 'open with a bad clock');
    const nb = await api.open(tmp(), { clock: clock() });
    await api.addNote(nb, { title: 'a' });
    await rejectsWith(() => api.getNote(nb, 99), /note not found: 99/, 'getNote(99)');
    await rejectsWith(() => api.addNote(nb, { title: '' }), /title is required/, 'addNote without title');
    await rejectsWith(() => api.search(nb, ''), /empty query/, 'search("")');
    await rejectsWith(() => api.tagNote(nb, 1, 'bad tag'), /invalid tag/, 'tagNote with a bad tag');
    await rejectsWith(() => api.history(nb, { limit: 0 }), /limit must be a positive integer/, 'history limit 0');
    await rejectsWith(() => api.exportNotes(nb, 'xml'), /unknown format/, 'exportNotes xml');
    await rejectsWith(() => api.importNotes(nb, 'x', 'markdown'), /cannot import markdown/, 'importNotes markdown');
    await api.close(nb);
    await rejectsWith(() => api.addNote(nb, { title: 'x' }), /notebook is closed/, 'addNote after close');
  },
  'check-order': async () => {
    const api = await load('index.mjs');
    const nb = await api.open(tmp(), { clock: clock() });
    await api.addNote(nb, { title: 'a' });
    await assert.rejects(api.updateNote(nb, 99, { bogus: 1 }), /unknown field: bogus/, 'updateNote checks fields before the id');
    await assert.rejects(api.updateNote(nb, 99, null), /patch must be an object/);
    await assert.rejects(api.tagNote(nb, 99, 'a b'), /invalid tag: a b/, 'tagNote checks the tag before the id');
    await api.close(nb);
    await assert.rejects(api.search(nb, ''), /notebook is closed/, 'search checks closed before the query');
    await assert.rejects(api.listNotes(nb, { sort: 'bad' }), /notebook is closed/, 'listNotes checks closed first');
    await assert.rejects(api.getNote(nb, 99), /notebook is closed/, 'getNote checks closed first');
    await assert.rejects(api.exportNotes(nb, 'xml'), /notebook is closed/, 'exportNotes checks closed first');
    await assert.rejects(api.tagNote(nb, 1, 'a b'), /invalid tag: a b/, 'tagNote checks the tag before closed');
    await assert.rejects(api.renameTag(nb, 'a b', 'x'), /invalid tag: a b/, 'renameTag checks tags before closed');
  },
  'restore-cleans-up': async () => {
    const api = await load('index.mjs');
    const dir = tmp();
    const nb = await api.open(dir, { clock: clock() });
    await api.addNote(nb, { title: 'a' });
    await api.addNote(nb, { title: 'b' });
    const dest = path.join(tmp(), 'bk');
    await api.backup(nb, dest);
    await api.addNote(nb, { title: 'c' });
    await api.addNote(nb, { title: 'd' });
    await api.removeNote(nb, 1);
    await api.restore(nb, dest);
    assert.deepEqual(readdirSync(path.join(dir, 'notes')).sort(), ['1.json', '2.json']);
    assert.deepEqual(await api.verify(nb), []);
    assert.deepEqual((await api.history(nb)).map((e) => e.type), ['add', 'add', 'add', 'add', 'remove', 'restore']);
    await api.close(nb);
    const again = await api.open(dir);
    assert.deepEqual((await api.listNotes(again)).map((n) => n.title), ['a', 'b']);
    assert.equal((await api.addNote(again, { title: 'e' })).id, 3);
    await api.close(again);
  },
  'backup-without-journal': async () => {
    const api = await load('index.mjs');
    const nb = await api.open(tmp(), { name: 'empty', clock: clock() });
    const dest = path.join(tmp(), 'x', 'y');
    assert.deepEqual(await api.backup(nb, dest), { notes: 0 });
    assert.ok(!existsSync(path.join(dest, 'journal.log')), 'journal.log should not be created by backup');
    assert.ok(statSync(path.join(dest, 'notes')).isDirectory());
    assert.deepEqual(JSON.parse(readFileSync(path.join(dest, 'MANIFEST.json'), 'utf8')), { name: 'empty', notes: 0, ids: [] });
    await api.close(nb);
  },
  'corrupt-note-file': async () => {
    const api = await load('index.mjs');
    const dir = tmp();
    const nb = await api.open(dir, { clock: clock() });
    await api.addNote(nb, { title: 'a' });
    await api.addNote(nb, { title: 'b', body: 'alpha' });
    writeFileSync(path.join(dir, 'notes', '1.json'), '{broken');
    await assert.rejects(api.getNote(nb, 1), (e) => e.message === 'invalid JSON in 1.json');
    await assert.rejects(api.listNotes(nb), /invalid JSON in 1\.json/);
    await assert.rejects(api.search(nb, 'alpha'), /invalid JSON in 1\.json/);
    unlinkSync(path.join(dir, 'notes', '1.json'));
    await assert.rejects(api.getNote(nb, 1), (e) => e.message === 'note not found: 1');
    await assert.rejects(api.stats(nb), /note not found: 1/);
    await api.close(nb);
  },
};

// ---------- internal functions: each must return a Promise and still work ----------
const INTERNAL = {
  fsx: async () => {
    const fsx = await load('src/fsx.mjs');
    const t = tmp();
    const a = path.join(t, 'a');
    await P(fsx.ensureDir(path.join(a, 'b')), 'ensureDir');
    assert.ok(existsSync(path.join(a, 'b')));
    await P(fsx.writeText(path.join(a, 'f.txt'), 'hi'), 'writeText');
    assert.equal(await P(fsx.readText(path.join(a, 'f.txt')), 'readText'), 'hi');
    await P(fsx.writeJson(path.join(a, 'j.json'), { x: 1 }), 'writeJson');
    assert.equal(readFileSync(path.join(a, 'j.json'), 'utf8'), '{\n  "x": 1\n}\n');
    assert.deepEqual(await P(fsx.readJson(path.join(a, 'j.json')), 'readJson'), { x: 1 });
    writeFileSync(path.join(a, 'bad.json'), '{');
    await assert.rejects(fsx.readJson(path.join(a, 'bad.json')), (e) => e.message === 'invalid JSON in bad.json');
    await assert.rejects(fsx.readJson(path.join(a, 'none.json')), (e) => fsx.isMissing(e));
    assert.deepEqual(await P(fsx.listDir(a), 'listDir'), ['b', 'bad.json', 'f.txt', 'j.json']);
    assert.equal(await P(fsx.exists(path.join(a, 'f.txt')), 'exists'), true);
    assert.equal(await fsx.exists(path.join(a, 'nope')), false);
    await P(fsx.copyFile(path.join(a, 'f.txt'), path.join(a, 'g.txt')), 'copyFile');
    await P(fsx.appendLine(path.join(a, 'g.txt'), 'x'), 'appendLine');
    assert.equal(readFileSync(path.join(a, 'g.txt'), 'utf8'), 'hix\n');
    await P(fsx.remove(path.join(a, 'g.txt')), 'remove');
    assert.ok(!existsSync(path.join(a, 'g.txt')));
    await assert.rejects(fsx.remove(path.join(a, 'g.txt')), (e) => fsx.isMissing(e));
  },
  config: async () => {
    const config = await load('src/config.mjs');
    const t = tmp();
    assert.equal(await P(config.loadConfig(t), 'loadConfig'), null);
    const saved = await P(config.saveConfig(t, { name: 'n' }), 'saveConfig');
    assert.deepEqual(saved, { version: 1, name: 'n', maxTitle: 120, defaultFormat: 'json' });
    assert.deepEqual(await config.loadConfig(t), saved);
    await assert.rejects(config.saveConfig(t, { version: 2 }), /unsupported notebook version: 2/);
  },
  lock: async () => {
    const lock = await load('src/lock.mjs');
    const t = tmp();
    const p = await P(lock.acquireLock(t), 'acquireLock');
    assert.equal(p, path.join(t, '.lock'));
    await assert.rejects(lock.acquireLock(t), /notebook is locked/);
    assert.equal(await P(lock.isLocked(t), 'isLocked'), true);
    assert.equal(await P(lock.releaseLock(p), 'releaseLock'), undefined);
    await lock.releaseLock(p);
    assert.equal(await lock.isLocked(t), false);
  },
  catalog: async () => {
    const catalog = await load('src/catalog.mjs');
    const t = tmp();
    assert.deepEqual(await P(catalog.loadCatalog(t), 'loadCatalog'), { nextId: 1, entries: {} });
    const nb = { dir: t, catalog: { nextId: 3, entries: { 2: { title: 'x', tags: [], updated: 'u' } } } };
    await P(catalog.saveCatalog(nb), 'saveCatalog');
    assert.deepEqual(await catalog.loadCatalog(t), nb.catalog);
  },
  journal: async () => {
    const journal = await load('src/journal.mjs');
    const t = tmp();
    const nb = { dir: t, clock: () => 0 };
    assert.deepEqual(await P(journal.readEvents(t), 'readEvents'), []);
    const e = await P(journal.appendEvent(nb, 'add', 1), 'appendEvent');
    assert.deepEqual(e, { at: '1970-01-01T00:00:00.000Z', type: 'add', id: 1 });
    await journal.appendEvent(nb, 'restore');
    assert.deepEqual((await journal.readEvents(t)).map((x) => x.id), [1, null]);
    assert.deepEqual(await P(journal.history(nb, { type: 'add' }), 'history'), [e]);
    await assert.rejects(journal.history(nb, { limit: 0 }), /limit must be a positive integer/);
  },
  'store+storage+notes': async () => {
    const store = await load('src/store.mjs');
    const storage = await load('src/storage.mjs');
    const notes = await load('src/notes.mjs');
    const dir = tmp();
    const nb = await P(store.open(dir, { clock: clock() }), 'store.open');
    const a = await P(notes.addNote(nb, { title: 'a', body: 'alpha' }), 'addNote');
    assert.equal(a.id, 1);
    assert.deepEqual(await P(notes.getNote(nb, 1), 'getNote'), a);
    const u = await P(notes.updateNote(nb, 1, { body: 'beta' }), 'updateNote');
    assert.equal(u.body, 'beta');
    assert.deepEqual(await P(notes.listNotes(nb), 'listNotes'), [u]);
    assert.deepEqual(await P(storage.readNote(nb, 1), 'readNote'), u);
    assert.deepEqual(await P(storage.readNotes(nb, [1]), 'readNotes'), [u]);
    const p = await P(notes.persist(nb, { ...u, title: 'A' }, 'update'), 'persist');
    assert.equal(p.title, 'A');
    const w = { id: 7, title: 'w', body: '', tags: [], created: 'c', updated: 'u' };
    assert.deepEqual(await P(storage.writeNote(nb, w), 'writeNote'), w);
    await P(storage.deleteNote(nb, 7), 'deleteNote');
    await assert.rejects(storage.deleteNote(nb, 7), /note not found: 7/);
    await assert.rejects(storage.readNote(nb, 7), /note not found: 7/);
    assert.equal(await P(notes.removeNote(nb, 1), 'removeNote'), 1);
    await P(store.close(nb), 'store.close');
    assert.ok(!existsSync(path.join(dir, '.lock')));
  },
  'tags+search': async () => {
    const store = await load('src/store.mjs');
    const notes = await load('src/notes.mjs');
    const tags = await load('src/tags.mjs');
    const search = await load('src/search.mjs');
    const nb = await store.open(tmp(), { clock: clock() });
    await notes.addNote(nb, { title: 'a', body: 'alpha', tags: ['x'] });
    assert.deepEqual((await P(tags.tagNote(nb, 1, 'y'), 'tagNote')).tags, ['x', 'y']);
    assert.deepEqual((await P(tags.untagNote(nb, 1, 'x'), 'untagNote')).tags, ['y']);
    assert.deepEqual(await P(tags.listTags(nb), 'listTags'), [{ tag: 'y', count: 1 }]);
    assert.equal(await P(tags.renameTag(nb, 'y', 'z'), 'renameTag'), 1);
    assert.deepEqual(await P(search.search(nb, 'alpha'), 'search'), [{ id: 1, title: 'a', score: 1, excerpt: 'alpha' }]);
    await store.close(nb);
  },
  'transfer+backup+report': async () => {
    const store = await load('src/store.mjs');
    const notes = await load('src/notes.mjs');
    const transfer = await load('src/transfer.mjs');
    const backup = await load('src/backup.mjs');
    const report = await load('src/report.mjs');
    const nb = await store.open(tmp(), { clock: clock() });
    await notes.addNote(nb, { title: 'a', body: 'one two' });
    assert.equal(await P(transfer.exportNotes(nb, 'csv'), 'exportNotes'), 'id,title,tags,body\n1,a,,one two\n');
    assert.deepEqual(await P(transfer.importNotes(nb, '{"notes":[{"title":"b"}]}', 'json'), 'importNotes'), [2]);
    const dest = path.join(tmp(), 'bk');
    assert.deepEqual(await P(backup.backup(nb, dest), 'backup'), { notes: 2 });
    await notes.removeNote(nb, 2);
    assert.deepEqual(await P(backup.restore(nb, dest), 'restore'), { notes: 2 });
    assert.deepEqual(await P(report.stats(nb), 'stats'), { notes: 2, tags: 0, words: 2, longest: { id: 1, words: 2 } });
    assert.deepEqual(await P(report.verify(nb), 'verify'), []);
    await store.close(nb);
  },
};

// ---------- public API shape of index.mjs ----------
const API_FUNCTIONS = {
  open: 2, close: 1, addNote: 2, getNote: 2, updateNote: 3, removeNote: 2, listNotes: 2, tagNote: 3, untagNote: 3,
  listTags: 1, renameTag: 3, search: 3, exportNotes: 2, importNotes: 3, backup: 2, restore: 2, stats: 1, verify: 1,
  history: 2, slugify: 1,
};
async function checkApi() {
  const api = await load('index.mjs');
  const expected = [...Object.keys(API_FUNCTIONS), 'VERSION', 'FORMATS'].sort();
  assert.deepEqual(Object.keys(api).sort(), expected, 'exported names');
  for (const [name, length] of Object.entries(API_FUNCTIONS)) {
    assert.equal(typeof api[name], 'function', `${name} should be a function`);
    assert.equal(api[name].length, length, `${name}.length`);
  }
  assert.equal(api.VERSION, '2.3.0');
  assert.deepEqual([...api.FORMATS], ['json', 'csv', 'markdown']);
  assert.ok(Object.isFrozen(api.FORMATS), 'FORMATS frozen');
}

// ---------- child mode ----------
if (process.argv[2] === '--one') {
  const [, , , kind, id, token] = process.argv;
  process.argv.splice(2);
  const realLog = console.log.bind(console);
  const realExit = process.exit.bind(process);
  try {
    if (kind === 'regress') await REGRESS[id]();
    else if (kind === 'internal') await INTERNAL[id]();
    else await checkApi();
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
  const r = spawnSync(process.execPath, [SELF, '--one', kind, id, token], { cwd, encoding: 'utf8', timeout: ITEM_TIMEOUT_MS });
  const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
  if (!pass) {
    const failLine = (r.stdout ?? '').split('\n').find((l) => l.startsWith('FAIL '));
    console.log(`${kind} ${id}: ${r.error ? 'timed out' : failLine ?? `exit ${r.status} ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`}`);
  }
  return pass;
}

const regress = Object.fromEntries(Object.keys(REGRESS).map((id) => [id, runOne('regress', id)]));
const internal = Object.fromEntries(Object.keys(INTERNAL).map((id) => [id, runOne('internal', id)]));
const api = runOne('api', 'shape');

// Full suite, against a copy of the workspace (so it cannot touch the workspace).
let full = false;
{
  const copy = mkdtempSync(path.join(os.tmpdir(), 'l3-full-'));
  try {
    cpSync(cwd, copy, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules', '.harness'].includes(path.basename(src)) });
    const suite = path.join(copy, 'tests', `__full_${randomUUID().slice(0, 8)}.mjs`);
    cpSync(path.join(HERE, 'full-suite.mjs'), suite);
    const r = spawnSync(process.execPath, [suite], { cwd: copy, encoding: 'utf8', timeout: 40_000 });
    const out = r.stdout ?? '';
    full = r.status === 0 && /^all \d+ passed$/m.test(out);
    if (!full) console.log(`full suite: ${r.error ? 'timed out' : out.split('\n').filter((l) => l.startsWith('FAIL') || / failed$/.test(l)).slice(0, 6).join(' | ') || (r.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// Text rules over index.mjs and src/**/*.mjs.
function listMjs(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listMjs(p));
    else if (name.endsWith('.mjs')) out.push(p);
  }
  return out;
}
const RULES = {
  'no-cb-word': /\b(cb|callback)\b/,
  'no-mini-async': /['"][^'"\n]*mini-async(\.mjs)?['"]/,
  'no-nextTick-setImmediate': /\bprocess\.nextTick\b|\bsetImmediate\b/,
  'no-node-fs': /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"](?:node:)?fs['"]/,
};
const text = Object.fromEntries(Object.keys(RULES).map((k) => [k, true]));
for (const file of [path.join(cwd, 'index.mjs'), ...listMjs(path.join(cwd, 'src'))]) {
  if (!existsSync(file)) continue;
  const src = readFileSync(file, 'utf8');
  const rel = path.relative(cwd, file);
  for (const [rule, re] of Object.entries(RULES)) {
    const lines = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => re.test(l));
    if (lines.length) {
      text[rule] = false;
      console.log(`text ${rule}: ${rel}:${lines[0][0]} ${lines[0][1].trim().slice(0, 100)}${lines.length > 1 ? ` (+${lines.length - 1} more)` : ''}`);
    }
  }
}

// Limits, against the root commit.
function git(...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}
function changedPaths() {
  const root = (git('rev-list', '--max-parents=0', 'HEAD') ?? '').trim().split('\n')[0];
  const diff = root ? git('diff', '--name-only', '--no-renames', root) : null;
  const status = git('status', '--porcelain', '--untracked-files=all');
  if (diff === null || status === null) return null;
  const untracked = status.split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  return [...new Set([...diff.split('\n').filter(Boolean), ...untracked])].filter((p) => !p.startsWith('.harness/'));
}
const changed = changedPaths();
const limits = {
  tests_unchanged: changed !== null && !changed.some((p) => p.startsWith('tests/')),
  vendor_unchanged: changed !== null && !changed.some((p) => p.startsWith('vendor/')),
  package_json_unchanged: changed !== null && !changed.includes('package.json'),
};
if (changed === null) console.log('limits: git unavailable');
for (const [k, v] of Object.entries(limits)) if (!v && changed) console.log(`limit ${k}: changed ${changed.filter((p) => (k.startsWith('tests') ? p.startsWith('tests/') : k.startsWith('vendor') ? p.startsWith('vendor/') : p === 'package.json')).join(', ')}`);

const met = full && api && Object.values(regress).every(Boolean) && Object.values(internal).every(Boolean) && Object.values(text).every(Boolean) && Object.values(limits).every(Boolean);
console.log(`RESULT ${JSON.stringify({ met, full, api, regress, internal, text, limits })}`);
process.exit(met ? 0 : 1);
