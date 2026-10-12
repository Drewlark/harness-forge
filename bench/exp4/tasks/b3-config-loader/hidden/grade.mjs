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
const ORIGINAL_TEST = "import assert from 'node:assert/strict';\nimport { coerce } from './coerce.mjs';\nimport { get, loadConfig } from './load.mjs';\nimport { parseIni } from './parse.mjs';\n\nconst TEXT = [\n  '# demo config',\n  'name = demo',\n  'debug = false',\n  '',\n  '[server]',\n  'host = 0.0.0.0',\n  '  port = 8080  ',\n  '[db]',\n  'url = postgres://localhost/demo',\n].join('\\n');\n\nconst tests = [];\nconst test = (name, fn) => tests.push([name, fn]);\n\ntest('parseIni', () => {\n  assert.deepEqual(parseIni(TEXT), {\n    name: 'demo',\n    debug: 'false',\n    server: { host: '0.0.0.0', port: '8080' },\n    db: { url: 'postgres://localhost/demo' },\n  });\n});\n\ntest('coerce', () => {\n  assert.equal(coerce('true'), true);\n  assert.equal(coerce('false'), false);\n  assert.equal(coerce('42'), 42);\n  assert.equal(coerce('-7'), -7);\n  assert.equal(coerce('hello'), 'hello');\n  assert.equal(coerce('0.0.0.0'), '0.0.0.0');\n});\n\ntest('loadConfig coerces and merges over defaults', () => {\n  const defaults = { name: 'app', retries: 3, server: { port: 80, timeout: 30 } };\n  const config = loadConfig(TEXT, { defaults });\n  assert.deepEqual(config, {\n    name: 'demo',\n    retries: 3,\n    debug: false,\n    server: { host: '0.0.0.0', port: 8080, timeout: 30 },\n    db: { url: 'postgres://localhost/demo' },\n  });\n  assert.deepEqual(defaults.server, { port: 80, timeout: 30 });\n});\n\ntest('get', () => {\n  const config = loadConfig(TEXT);\n  assert.equal(get(config, 'server.port'), 8080);\n  assert.equal(get(config, 'name'), 'demo');\n  assert.equal(get(config, 'server.missing', 'x'), 'x');\n  assert.equal(get(config, 'nope.deeper', 5), 5);\n});\n\nlet failed = 0;\nfor (const [name, fn] of tests) {\n  try {\n    await fn();\n    console.log('ok   ' + name);\n  } catch (err) {\n    failed++;\n    console.log('FAIL ' + name + ': ' + err.message);\n  }\n}\nconsole.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');\nprocess.exitCode = failed ? 1 : 0;\n";

const MODULES = ['parse.mjs', 'coerce.mjs', 'load.mjs'];

const syntaxAtLine = (fn, n, extra, what) =>
  assert.throws(fn, (e) => e instanceof SyntaxError && new RegExp('line ' + n + '(?!\\d)').test(e.message) && (!extra || e.message.includes(extra)), what);

const ITEMS = {
  'semicolon-comments': {
    n: 1,
    check: ({ parse }) => {
      assert.deepEqual(parse.parseIni('; top comment\nname = x\n  ;indented = comment\n[s]\n;k = v\nk = 1\n# hash = still'), { name: 'x', s: { k: '1' } });
      assert.deepEqual(parse.parseIni('a = 1;2'), { a: '1;2' });
    },
  },
  'missing-equals': {
    n: 2,
    check: ({ parse }) => {
      syntaxAtLine(() => parse.parseIni('a = 1\njust words'), 2, '', 'line 2');
      syntaxAtLine(() => parse.parseIni('# c\n\n[s]\nk = v\n\n  oops  \nz = 1'), 6, '', 'line 6');
      syntaxAtLine(() => parse.parseIni('[s'), 1, '', 'broken header');
      const lines = Array.from({ length: 11 }, (_, i) => 'k' + i + ' = ' + i);
      lines.push('nothing here');
      syntaxAtLine(() => parse.parseIni(lines.join('\n')), 12, '', 'line 12');
      assert.deepEqual(parse.parseIni('a = \nb=c=d'), { a: '', b: 'c=d' });
    },
  },
  'duplicate-keys': {
    n: 3,
    check: ({ parse }) => {
      syntaxAtLine(() => parse.parseIni('a = 1\nb = 2\na = 3'), 3, 'duplicate key', 'top-level');
      syntaxAtLine(() => parse.parseIni('[s]\nk = 1\n\nk = 2'), 4, 'duplicate key', 'in a section');
      syntaxAtLine(() => parse.parseIni('[s]\nk = 1\n[t]\nk = 2\n[s]\nj = 3\nk = 4'), 7, 'duplicate key', 'reopened section');
      assert.deepEqual(parse.parseIni('k = 0\n[s]\nk = 1\n[t]\nk = 2\n[s]\nj = 3'), { k: '0', s: { k: '1', j: '3' }, t: { k: '2' } });
    },
  },
  'value-types': {
    n: 4,
    check: ({ coerce: c }) => {
      for (const t of ['true', 'TRUE', 'yes', 'Yes', 'on', 'ON']) assert.equal(c.coerce(t), true, t);
      for (const f of ['false', 'False', 'no', 'NO', 'off', 'oFF']) assert.equal(c.coerce(f), false, f);
      assert.equal(c.coerce('0.5'), 0.5);
      assert.equal(c.coerce('-2.25'), -2.25);
      assert.equal(c.coerce('10.0'), 10);
      for (const s of ['1.2.3', '.5', '5.', 'yess', 'onion', '1e3', '0x10', '']) assert.equal(c.coerce(s), s, s);
      assert.equal(c.coerce('12'), 12);
    },
  },
  'quoted-values': {
    n: 5,
    check: ({ load }) => {
      const config = load.loadConfig('name = "42"\nflag = "true"\npad = "  x "\nempty = ""\nn = 42\n[s]\nv = "007"\nw = 7');
      assert.deepEqual(config, { name: '42', flag: 'true', pad: '  x ', empty: '', n: 42, s: { v: '007', w: 7 } });
    },
  },
  'get-falsy': {
    n: 6,
    check: ({ load }) => {
      const config = { a: { zero: 0, no: false, empty: '', nil: null }, top: 0 };
      assert.equal(load.get(config, 'a.zero', 9), 0);
      assert.equal(load.get(config, 'a.no', true), false);
      assert.equal(load.get(config, 'a.empty', 'x'), '');
      assert.equal(load.get(config, 'top', 1), 0);
      assert.equal(load.get(config, 'a.missing', 'x'), 'x');
      assert.equal(load.get(config, 'b.c', 'y'), 'y');
      assert.equal(load.get(config, 'a.zero.deeper', 'z'), 'z');
    },
  },
  'env-overrides': {
    n: 7,
    check: ({ load }) => {
      const text = 'name = demo\n[server]\nhost = localhost\nport = 8080';
      const env = { APP_SERVER__PORT: '9000', APP_LOG_LEVEL: 'info', APP_NAME: 'prod', APP_CACHE__TTL: '60', PATH: '/bin', HOME: '/root' };
      const config = load.loadConfig(text, { defaults: { name: 'base', server: { timeout: 5 }, retries: 2 }, env });
      assert.deepEqual(config, {
        name: 'prod',
        log_level: 'info',
        retries: 2,
        server: { host: 'localhost', port: 9000, timeout: 5 },
        cache: { ttl: 60 },
      });
      const c2 = load.loadConfig('', { defaults: { server: { port: 1 } }, env: { APP_SERVER__PORT: '2', APP_DEBUG: 'false' } });
      assert.deepEqual(c2, { server: { port: 2 }, debug: false });
      assert.deepEqual(load.loadConfig('a = 1', {}), { a: 1 });
    },
  },
  'required-keys': {
    n: 8,
    check: ({ load }) => {
      const text = 'name = demo\n[server]\nport = 0';
      assert.deepEqual(load.loadConfig(text, { required: ['name', 'server.port'] }), { name: 'demo', server: { port: 0 } });
      assert.throws(() => load.loadConfig(text, { required: ['name', 'server.host', 'db.url'] }), (e) => e instanceof Error && e.message === 'missing required key: server.host');
      assert.throws(() => load.loadConfig(text, { required: ['db.url', 'server.host'] }), (e) => e instanceof Error && e.message === 'missing required key: db.url');
      assert.deepEqual(load.loadConfig(text, { defaults: { server: { host: 'h' } }, required: ['server.host'] }).server, { host: 'h', port: 0 });
      assert.deepEqual(load.loadConfig(text, { required: [] }).name, 'demo');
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
