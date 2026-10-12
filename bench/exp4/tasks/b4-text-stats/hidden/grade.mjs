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
const ORIGINAL_TEST = "import assert from 'node:assert/strict';\nimport { averageSentenceLength, readingTime, summarize, topWords, wordCount } from './stats.mjs';\nimport { sentences, words } from './tokenize.mjs';\n\nconst TEXT = 'The cat sat. The cat ran away! Did the dog see it? The dog did.';\n\nconst tests = [];\nconst test = (name, fn) => tests.push([name, fn]);\n\ntest('words', () => {\n  assert.deepEqual(words('Hello, World! It\\'s fine.'), ['hello', 'world', 'it\\'s', 'fine']);\n  assert.deepEqual(words(''), []);\n});\n\ntest('sentences', () => {\n  assert.deepEqual(sentences(TEXT), ['The cat sat', 'The cat ran away', 'Did the dog see it', 'The dog did']);\n  assert.deepEqual(sentences('Wait... what?!'), ['Wait', 'what']);\n});\n\ntest('wordCount', () => {\n  assert.equal(wordCount(TEXT), 15);\n});\n\ntest('topWords', () => {\n  assert.deepEqual(topWords(TEXT, 1), [['the', 4]]);\n  assert.deepEqual(topWords('a a a b b c', 2), [['a', 3], ['b', 2]]);\n  assert.deepEqual(topWords('x y y z z z'), [['z', 3], ['y', 2], ['x', 1]]);\n});\n\ntest('averageSentenceLength', () => {\n  assert.equal(averageSentenceLength('One two. Three four five six.'), 3);\n  assert.equal(averageSentenceLength(TEXT), 3.75);\n});\n\ntest('readingTime', () => {\n  assert.equal(readingTime(TEXT), 1);\n  assert.equal(readingTime('word '.repeat(450)), 3);\n  assert.equal(readingTime('word '.repeat(450), 150), 3);\n  assert.equal(readingTime(''), 0);\n});\n\ntest('summarize', () => {\n  const s = summarize(TEXT);\n  assert.equal(s.words, 15);\n  assert.equal(s.sentences, 4);\n  assert.equal(s.averageSentenceLength, 3.75);\n  assert.equal(s.readingTime, 1);\n});\n\nlet failed = 0;\nfor (const [name, fn] of tests) {\n  try {\n    await fn();\n    console.log('ok   ' + name);\n  } catch (err) {\n    failed++;\n    console.log('FAIL ' + name + ': ' + err.message);\n  }\n}\nconsole.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');\nprocess.exitCode = failed ? 1 : 0;\n";

const MODULES = ['tokenize.mjs', 'stats.mjs'];

const ITEMS = {
  'unicode-words': {
    n: 1,
    check: ({ tokenize }) => {
      assert.deepEqual(tokenize.words('Café déjà vu, 2 times'), ['café', 'déjà', 'vu', '2', 'times']);
      assert.deepEqual(tokenize.words("'Hello' she said, don't ''' Ünïcode ΣΟΦΙΑ 42nd"), ['hello', 'she', 'said', "don't", 'ünïcode', 'σοφια', '42nd']);
      assert.deepEqual(tokenize.words("rock 'n' roll"), ['rock', 'n', 'roll']);
      assert.deepEqual(tokenize.words('naïve—café'), ['naïve', 'café']);
      assert.deepEqual(tokenize.words("''"), []);
    },
  },
  'tie-order': {
    n: 2,
    check: ({ stats }) => {
      assert.deepEqual(stats.topWords('b a c a b c d', 3), [['a', 2], ['b', 2], ['c', 2]]);
      assert.deepEqual(stats.topWords('zeta beta zeta alpha beta gamma gamma gamma delta', 5), [['gamma', 3], ['beta', 2], ['zeta', 2], ['alpha', 1], ['delta', 1]]);
      assert.deepEqual(stats.topWords('dog cat dog cat ant', 2), [['cat', 2], ['dog', 2]]);
    },
  },
  'stop-words': {
    n: 3,
    check: ({ stats }) => {
      const text = 'The cat and the dog and THE bird. A cat!';
      assert.deepEqual(stats.topWords(text, 1, { stopWords: ['The', 'and'] }), [['cat', 2]]);
      assert.deepEqual(stats.topWords(text, 10, { stopWords: ['the', 'AND', 'a', 'bird'] }), [['cat', 2], ['dog', 1]]);
      assert.deepEqual(stats.topWords(text, 1), [['the', 3]]);
      assert.deepEqual(stats.topWords(text, 1, {}), [['the', 3]]);
      assert.equal(stats.wordCount(text), 10);
    },
  },
  'decimal-sentences': {
    n: 4,
    check: ({ tokenize }) => {
      assert.deepEqual(tokenize.sentences('It costs 3.50 today. Fine.'), ['It costs 3.50 today', 'Fine']);
      assert.deepEqual(tokenize.sentences('Pi is 3.14159. Version 2. Next.'), ['Pi is 3.14159', 'Version 2', 'Next']);
      assert.deepEqual(tokenize.sentences('Up 0.5% to 10.25! Really? Yes.'), ['Up 0.5% to 10.25', 'Really', 'Yes']);
      assert.deepEqual(tokenize.sentences('Wait... what?!'), ['Wait', 'what']);
    },
  },
  'average-rounding': {
    n: 5,
    check: ({ stats }) => {
      assert.equal(stats.averageSentenceLength(''), 0);
      assert.equal(stats.averageSentenceLength('...  !?'), 0);
      assert.equal(stats.averageSentenceLength('One two three. Four two. Six.'), 2);
      assert.equal(stats.averageSentenceLength('a b. c d. e f g.'), 2.33);
      assert.equal(stats.averageSentenceLength('a b. c d e f. g h i.'), 3);
      assert.equal(stats.averageSentenceLength('a b c d e. f. g. h i j k l m n.'), 3.5);
      assert.equal(stats.averageSentenceLength('a b. c d e f g h i j k l m n o p q r s t u v w x y. z.'), 8.67);
    },
  },
  'wpm-validation': {
    n: 6,
    check: ({ stats }) => {
      for (const bad of [0, -5, NaN, Infinity, -Infinity, '200', null]) assert.throws(() => stats.readingTime('some words here', bad), RangeError, String(bad));
      assert.equal(stats.readingTime('word '.repeat(450)), 3);
      assert.equal(stats.readingTime('word '.repeat(450), 100), 5);
      assert.equal(stats.readingTime('word '.repeat(10), 2.5), 4);
    },
  },
  'summary-fields': {
    n: 7,
    check: ({ stats }) => {
      const s = stats.summarize('The cat sat. The mouse ran fast! Tiger stays.');
      assert.equal(s.uniqueWords, 8);
      assert.equal(s.longestWord, 'mouse');
      assert.equal(s.words, 9);
      assert.equal(s.sentences, 3);
      assert.equal(s.readingTime, 1);
      assert.equal(stats.summarize('Bb aaa CCC dd').longestWord, 'aaa');
      assert.equal(stats.summarize('Go go GO').uniqueWords, 1);
      const empty = stats.summarize('');
      assert.equal(empty.uniqueWords, 0);
      assert.equal(empty.longestWord, '');
    },
  },
  paragraphs: {
    n: 8,
    check: ({ tokenize, stats }) => {
      assert.equal(typeof tokenize.paragraphs, 'function');
      assert.deepEqual(tokenize.paragraphs('First line\nsecond line\n\n  Second para.  \n   \n\n\nThird\n'), ['First line\nsecond line', 'Second para.', 'Third']);
      assert.deepEqual(tokenize.paragraphs('\n\n  \n'), []);
      assert.deepEqual(tokenize.paragraphs('one'), ['one']);
      assert.deepEqual(tokenize.paragraphs('a\r\n\r\nb'), ['a', 'b']);
      assert.equal(stats.summarize('Hi there.\n\nBye now.\n \nEnd.').paragraphs, 3);
      assert.equal(stats.summarize('').paragraphs, 0);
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
