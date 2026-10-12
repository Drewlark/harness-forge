// Tests for layercfg (see SPEC.md). They cover part of the specification.
// Run with: node test.mjs
import assert from 'node:assert/strict';
import { ConfigError } from './src/errors.mjs';
import { parseIni } from './src/ini.mjs';
import { interpolate } from './src/interpolate.mjs';
import { loadConfig } from './src/load.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/** Asserts that fn throws a ConfigError with exactly this message. */
function throwsConfig(fn, message) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ConfigError, `expected a ConfigError, got ${err}`);
    assert.equal(err.message, message);
    return true;
  });
}

const load = (texts, env = {}, extra = {}) => loadConfig({ sources: texts.map((text, i) => ({ name: `f${i + 1}.ini`, text })), env, ...extra });

test('parse: keys and sections', () => {
  assert.deepEqual(parseIni('name = demo\n[server]\nhost = localhost\nport = 8080\n'), { main: { name: 'demo' }, server: { host: 'localhost', port: '8080' } });
});

test('parse: whitespace around keys and values is trimmed', () => {
  assert.deepEqual(parseIni('  key   =   some value  \nb=c\n\t[ s ]\t\n  x\t=\ty'), { main: { key: 'some value', b: 'c' }, s: { x: 'y' } });
});

test('parse: comment and blank lines are ignored', () => {
  assert.deepEqual(parseIni('# comment\n; another\n\n   # indented\n\t; tabbed\nk = v\n'), { main: { k: 'v' } });
});

test('parse: section names and keys are lowercased', () => {
  const c = parseIni('[Server]\nPort = 1\n[SERVER]\nHost = h');
  assert.deepEqual(c, { server: { port: '1', host: 'h' } });
});

test('parse: keys before the first header go to main', () => {
  assert.deepEqual(parseIni('a = 1\n[s]\nb = 2\n[main]\nc = 3'), { main: { a: '1', c: '3' }, s: { b: '2' } });
  assert.deepEqual(Object.keys(parseIni('[s]\nb = 2')), ['s']);
  assert.deepEqual(parseIni('# only comments\n'), {});
});

test('parse: invalid section headers', () => {
  for (const bad of ['[a b]', '[]', '[x] y', '[x] # comment', '[x', '[a.b]']) throwsConfig(() => parseIni(`ok = 1\n${bad}\n`), '<input>:2: invalid section header');
});

test('parse: inline comments on unquoted values', () => {
  const c = parseIni('a = red #1\nb = red#1\nc = x ; note\nd = #all comment\ne = semi;colon\nf = tab\t# c');
  assert.deepEqual(c.main, { a: 'red', b: 'red#1', c: 'x', d: '', e: 'semi;colon', f: 'tab' });
});

test('parse: an unknown escape is an error', () => {
  throwsConfig(() => parseIni('ok = 1\na = "bad \\q"'), '<input>:2: invalid escape \\q');
  throwsConfig(() => parseIni('a = "\\$x"'), '<input>:1: invalid escape \\$');
});

test('parse: continuation lines are raw value text', () => {
  const c = parseIni('cmd = run \\\n[x] = y\nv = a \\\n  \\\n   b\nw = c\\\n# d');
  assert.deepEqual(c.main, { cmd: 'run [x] = y', v: 'a b', w: 'c' });
});

test('parse: quoted values do not continue', () => {
  const c = parseIni('a = "x \\\\"\nb = 2\nc = \'y \\\'\nd = 3');
  assert.deepEqual(c.main, { a: 'x \\', b: '2', c: 'y \\', d: '3' });
});

test('parse: a key cannot be both plain and a list', () => {
  throwsConfig(() => parseIni('h = 1\nh[] = 2'), '<input>:2: cannot mix h and h[]');
  throwsConfig(() => parseIni('[s]\nH[] = 1\nh = 2'), '<input>:3: cannot mix h and h[]');
});

test('parse: duplicate keys', () => {
  throwsConfig(() => parseIni('a = 1\nA = 2'), '<input>:2: duplicate key a');
  throwsConfig(() => parseIni('[s]\nk = 1\n[t]\n[s]\nk = 2'), '<input>:5: duplicate key k');
  assert.deepEqual(parseIni('[s]\nk = 1\n[t]\nk = 2'), { s: { k: '1' }, t: { k: '2' } });
});

test('interpolate: cross-section reference', () => {
  const c = interpolate({ db: { host: 'db1', port: '5432' }, app: { dsn: 'pg://${db.host}:${db.port}' } });
  assert.equal(c.app.dsn, 'pg://db1:5432');
});

test('interpolate: chained and forward references', () => {
  const c = interpolate({ a: { x: '${y}-x', y: '${b.z}-y' }, b: { z: 'z' } });
  assert.deepEqual(c, { a: { x: 'z-y-x', y: 'z-y' }, b: { z: 'z' } });
});

test('interpolate: an undefined environment variable is an error', () => {
  throwsConfig(() => interpolate({ s: { k: '${env:NOPE}' } }, {}), 's.k: undefined environment variable NOPE');
  throwsConfig(() => interpolate({ s: { k: '${env:HOME}' } }, { home: '/x' }), 's.k: undefined environment variable HOME');
});

test('interpolate: environment fallbacks', () => {
  const v = (text, env) => interpolate({ s: { k: text } }, env).s.k;
  assert.equal(v('${env:PORT:-8080}', {}), '8080');
  assert.equal(v('${env:PORT:-8080}', { PORT: '' }), '8080');
  assert.equal(v('${env:PORT:-8080}', { PORT: '9' }), '9');
  assert.equal(v('[${env:X:-}]', {}), '[]');
  assert.equal(v('${env:X:-a b:c}', {}), 'a b:c');
  assert.equal(v('${env:X:-$$}', {}), '$$');
});

test('interpolate: an unterminated reference is an error', () => {
  throwsConfig(() => interpolate({ s: { host: 'h', k: 'x ${host' } }), 's.k: unterminated reference');
});

test('load: a single source', () => {
  assert.deepEqual(loadConfig({ sources: [{ name: 'a.ini', text: '[s]\nk = v\nl[] = 1' }] }), { s: { k: 'v', l: ['1'] } });
});

test('load: lists are replaced, not concatenated', () => {
  assert.deepEqual(load(['h[] = a\nh[] = b', 'h[] = c']).main.h, ['c']);
  assert.equal(load(['h[] = a', 'h = z']).main.h, 'z');
  assert.deepEqual(load(['h = z', 'h[] = a']).main.h, ['a']);
});

test('load: interpolation sees the merged sources', () => {
  const c = load(['[db]\nhost = db1\n[app]\ndsn = pg://${db.host}/x', '[db]\nhost = db2']);
  assert.equal(c.app.dsn, 'pg://db2/x');
});

test('load: environment overrides', () => {
  const c = load(['[server]\nport = 8080\nhost = h'], { APP__SERVER__PORT: '9090', APP__SERVER__MAX_CONN: '5', APP__CACHE__TTL: '60', HOME: '/root' });
  assert.deepEqual(c, { server: { port: '9090', host: 'h', max_conn: '5' }, cache: { ttl: '60' } });
});

test('load: environment override values are interpolated', () => {
  const c = load(['[s]\nhost = h\nurl = none'], { APP__S__URL: 'http://${s.host}:${env:PORT:-80}' });
  assert.equal(c.s.url, 'http://h:80');
});

test('load: the result is deeply frozen', () => {
  const c = load(['[s]\nk = v\nl[] = 1']);
  assert.ok(Object.isFrozen(c));
  assert.ok(Object.isFrozen(c.s));
  assert.ok(Object.isFrozen(c.s.l));
});

test('load: no sources, only the environment', () => {
  assert.deepEqual(loadConfig({ sources: [], env: { APP__A__B: 'c' } }), { a: { b: 'c' } });
});


let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok   ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + ': ' + (err?.message ?? err));
  }
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
