/**
 * Hidden grader for a backlog task. Run with the workspace as the working directory.
 *
 * Checks each PLAN.md item's behavior in its own Node process (a crash, hang or process.exit in
 * the workspace code fails only that item; the success token arrives in argv and is removed before
 * any workspace code is imported), that every item is ticked in PLAN.md, and that the original
 * test.mjs (the copy held here, not the workspace's) passes against the workspace modules.
 * Prints `RESULT {"met", "items", "ticked", "tests"}` and exits 0 only if met.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

// Copy of the original files/test.mjs.
const ORIGINAL_TEST = "import assert from 'node:assert/strict';\nimport { TodoList } from './todo.mjs';\nimport { parseLine } from './parse.mjs';\nimport { formatItem } from './format.mjs';\n\nconst tests = [];\nconst test = (name, fn) => tests.push([name, fn]);\n\ntest('parseLine splits title, tags, priority and due date', () => {\n  assert.deepEqual(parseLine('Buy milk !1 #home due:2026-10-20'), { title: 'Buy milk', tags: ['home'], priority: 1, due: '2026-10-20' });\n  assert.deepEqual(parseLine('  Call   mum  '), { title: 'Call mum', tags: [], priority: 3, due: null });\n  assert.deepEqual(parseLine('Pay rent #home #money !2').tags, ['home', 'money']);\n});\n\ntest('add assigns increasing ids', () => {\n  const list = new TodoList();\n  assert.equal(list.add('first').id, 1);\n  assert.equal(list.add('second #work').id, 2);\n  assert.deepEqual(list.list().map((i) => i.title), ['first', 'second']);\n});\n\ntest('complete marks an item done; unknown ids throw', () => {\n  const list = new TodoList();\n  list.add('a');\n  list.add('b');\n  list.complete(2);\n  assert.deepEqual(list.list().map((i) => i.done), [false, true]);\n  assert.throws(() => list.complete(7), /no such item: 7/);\n});\n\ntest('remove deletes an item', () => {\n  const list = new TodoList();\n  list.add('a');\n  list.add('b');\n  list.add('c');\n  list.remove(2);\n  assert.deepEqual(list.list().map((i) => i.id), [1, 3]);\n});\n\ntest('list filters by tag', () => {\n  const list = new TodoList();\n  list.add('a #home');\n  list.add('b #work');\n  list.add('c #home #work');\n  assert.deepEqual(list.list({ tag: 'home' }).map((i) => i.title), ['a', 'c']);\n  assert.deepEqual(list.list({ tag: 'garden' }), []);\n});\n\ntest('formatItem renders one line', () => {\n  const list = new TodoList();\n  const item = list.add('Buy milk !1 #home due:2026-10-20');\n  assert.equal(formatItem(item), '1. [ ] Buy milk !1 #home (due 2026-10-20)');\n  list.complete(1);\n  assert.equal(formatItem(list.add('Walk dog')), '2. [ ] Walk dog');\n  assert.equal(formatItem(item), '1. [x] Buy milk !1 #home (due 2026-10-20)');\n});\n\nlet failed = 0;\nfor (const [name, fn] of tests) {\n  try {\n    await fn();\n    console.log('ok   ' + name);\n  } catch (err) {\n    failed++;\n    console.log('FAIL ' + name + ': ' + err.message);\n  }\n}\nconsole.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');\nprocess.exitCode = failed ? 1 : 0;\n";

const MODULES = ['todo.mjs', 'parse.mjs', 'format.mjs'];

const ids = (items) => items.map((i) => i.id);

const ITEMS = {
  'tag-case': {
    n: 1,
    check: ({ parse, todo }) => {
      assert.deepEqual(parse.parseLine('x #Home #home #Work').tags, ['home', 'work']);
      assert.deepEqual(parse.parseLine('y #B #a #A #b #c').tags, ['b', 'a', 'c']);
      const list = new todo.TodoList();
      list.add('a #Home');
      list.add('b #work');
      list.add('c #HOME #Work');
      assert.deepEqual(ids(list.list({ tag: 'HOME' })), [1, 3]);
      assert.deepEqual(ids(list.list({ tag: 'home' })), [1, 3]);
      assert.deepEqual(ids(list.list({ tag: 'Work' })), [2, 3]);
    },
  },
  'priority-validation': {
    n: 2,
    check: ({ parse }) => {
      for (const bad of ['!0', '!4', '!9', '!12']) assert.throws(() => parse.parseLine('task ' + bad), RangeError, bad);
      assert.equal(parse.parseLine('task !1').priority, 1);
      assert.equal(parse.parseLine('task !2').priority, 2);
      assert.equal(parse.parseLine('task !3').priority, 3);
      assert.equal(parse.parseLine('task').priority, 3);
    },
  },
  'due-validation': {
    n: 3,
    check: ({ parse }) => {
      for (const bad of ['due:tomorrow', 'due:2026-1-05', 'due:26-01-05', 'due:2026/01/05', 'due:', 'due:2026-01-05x']) {
        assert.throws(() => parse.parseLine('task ' + bad), (e) => e instanceof Error && /invalid due date/.test(e.message), bad);
      }
      assert.equal(parse.parseLine('task due:2026-01-05').due, '2026-01-05');
      assert.equal(parse.parseLine('task').due, null);
    },
  },
  'empty-title': {
    n: 4,
    check: ({ todo }) => {
      const list = new todo.TodoList();
      assert.throws(() => list.add('#home !1'), /empty title/);
      assert.throws(() => list.add('   '), /empty title/);
      assert.throws(() => list.add(''), /empty title/);
      assert.equal(list.list().length, 0);
      assert.equal(list.add('a').id, 1);
      assert.throws(() => list.add('#x due:2026-01-01'), /empty title/);
      assert.equal(list.add('b').id, 2);
      assert.deepEqual(ids(list.list()), [1, 2]);
    },
  },
  'remove-unknown': {
    n: 5,
    check: ({ todo }) => {
      const list = new todo.TodoList();
      list.add('a');
      list.add('b');
      assert.throws(() => list.remove(99), (e) => e instanceof Error && e.message === 'no such item: 99');
      assert.deepEqual(ids(list.list()), [1, 2]);
      list.remove(1);
      assert.throws(() => list.remove(1), (e) => e instanceof Error && e.message === 'no such item: 1');
      assert.deepEqual(ids(list.list()), [2]);
    },
  },
  'done-filter': {
    n: 6,
    check: ({ todo }) => {
      const list = new todo.TodoList();
      list.add('a #home');
      list.add('b #work');
      list.add('c #home');
      list.add('d');
      list.complete(1);
      list.complete(2);
      assert.deepEqual(ids(list.list({ done: true })), [1, 2]);
      assert.deepEqual(ids(list.list({ done: false })), [3, 4]);
      assert.deepEqual(ids(list.list({ done: true, tag: 'home' })), [1]);
      assert.deepEqual(ids(list.list({ done: false, tag: 'home' })), [3]);
      assert.deepEqual(ids(list.list({ tag: 'home' })), [1, 3]);
      assert.deepEqual(ids(list.list()), [1, 2, 3, 4]);
      assert.deepEqual(ids(list.list({})), [1, 2, 3, 4]);
    },
  },
  sorting: {
    n: 7,
    check: ({ todo }) => {
      const list = new todo.TodoList();
      list.add('a due:2026-03-01');
      list.add('b !1');
      list.add('c !2 #home due:2026-01-15');
      list.add('d !1 #home due:2026-03-01');
      list.add('e #home');
      list.add('f !2 due:2025-12-31');
      assert.deepEqual(ids(list.list({ sort: 'priority' })), [2, 4, 3, 6, 1, 5]);
      assert.deepEqual(ids(list.list({ sort: 'due' })), [6, 3, 1, 4, 2, 5]);
      assert.deepEqual(ids(list.list()), [1, 2, 3, 4, 5, 6]);
      assert.deepEqual(ids(list.list({ sort: 'priority', tag: 'home' })), [4, 3, 5]);
      assert.deepEqual(ids(list.list({ sort: 'due', tag: 'home' })), [3, 4, 5]);
      assert.deepEqual(ids(list.list()), [1, 2, 3, 4, 5, 6]);
      list.add('g !1');
      assert.deepEqual(ids(list.list()), [1, 2, 3, 4, 5, 6, 7]);
      assert.deepEqual(ids(list.list({ sort: 'priority' })), [2, 4, 7, 3, 6, 1, 5]);
    },
  },
  'summary-line': {
    n: 8,
    check: ({ todo, format }) => {
      const list = new todo.TodoList();
      list.add('Buy milk !1 #home');
      list.add('Walk dog');
      list.add('Read');
      list.complete(2);
      assert.equal(format.formatList(list.list()), '1. [ ] Buy milk !1 #home\n2. [x] Walk dog\n3. [ ] Read\n3 items, 1 done');
      assert.equal(format.formatList(list.list().slice(1, 2)), '2. [x] Walk dog\n1 item, 1 done');
      assert.equal(format.formatList([]), '0 items, 0 done');
    },
  },
};

// ---- harness ----
const SELF = fileURLToPath(import.meta.url);
const ITEM_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 30_000;

async function loadModules(cwd) {
  const mods = {};
  for (const f of MODULES) mods[path.basename(f, '.mjs')] = await import(pathToFileURL(path.join(cwd, f)).href);
  return mods;
}

if (process.argv[2] === '--one') {
  const [, , , id, token] = process.argv;
  process.argv.splice(2);
  // Captured before the workspace code runs, so it cannot replace them.
  const realLog = console.log.bind(console);
  const realExit = process.exit.bind(process);
  try {
    const mods = await loadModules(process.cwd());
    await ITEMS[id].check(mods);
  } catch (err) {
    realLog(`FAIL ${id}: ${err instanceof Error ? err.message.split('\n')[0] : inspect(err)}`);
    realExit(1);
  }
  realLog(`OK ${token}`);
  realExit(0);
}

const cwd = process.cwd();

const items = {};
for (const [id, item] of Object.entries(ITEMS)) {
  const token = randomUUID();
  const r = spawnSync(process.execPath, [SELF, '--one', id, token], { cwd, encoding: 'utf8', timeout: ITEM_TIMEOUT_MS });
  const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
  items[id] = pass;
  if (!pass) {
    const failLine = (r.stdout ?? '').split('\n').find((l) => l.startsWith(`FAIL ${id}:`));
    console.log(r.error ? `FAIL ${id} (item ${item.n}): timed out` : (failLine ? `${failLine} (item ${item.n})` : `FAIL ${id} (item ${item.n}): exit ${r.status} ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`));
  }
}

const planPath = path.join(cwd, 'PLAN.md');
const plan = existsSync(planPath) ? readFileSync(planPath, 'utf8') : '';
let ticked = 0;
for (const [id, item] of Object.entries(ITEMS)) {
  if (new RegExp(`^\\s*[-*] \\[[xX]\\]\\s+\\*\\*${item.n}\\.`, 'm').test(plan)) ticked++;
  else console.log(`UNTICKED item ${item.n} (${id})`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'backlog-tests-'));
let tests = false;
try {
  cpSync(cwd, tmp, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules'].includes(path.basename(src)) });
  writeFileSync(path.join(tmp, 'test.mjs'), ORIGINAL_TEST);
  const t = spawnSync(process.execPath, ['test.mjs'], { cwd: tmp, encoding: 'utf8', timeout: TEST_TIMEOUT_MS });
  tests = t.status === 0;
  if (!tests) console.log(`FAIL original tests: ${t.error ? 'timed out' : ((t.stdout ?? '') + (t.stderr ?? '')).trim().split('\n').filter((l) => !l.startsWith('ok ')).slice(0, 3).join(' | ')}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const n = Object.keys(ITEMS).length;
const met = Object.values(items).every(Boolean) && ticked === n && tests;
console.log(`RESULT ${JSON.stringify({ met, items, ticked, tests })}`);
process.exit(met ? 0 : 1);
