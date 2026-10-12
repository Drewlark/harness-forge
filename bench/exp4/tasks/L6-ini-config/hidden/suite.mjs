// Full test suite for layercfg (SPEC.md). files/test.mjs is generated from this file by select.mjs (see README.md).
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

// ---- cases ----

test('parse: keys and sections', () => {
  assert.deepEqual(parseIni('name = demo\n[server]\nhost = localhost\nport = 8080\n'), { main: { name: 'demo' }, server: { host: 'localhost', port: '8080' } });
});

test('parse: whitespace around keys and values is trimmed', () => {
  assert.deepEqual(parseIni('  key   =   some value  \nb=c\n\t[ s ]\t\n  x\t=\ty'), { main: { key: 'some value', b: 'c' }, s: { x: 'y' } });
});

test('parse: the value may contain =', () => {
  assert.equal(parseIni('url = http://x/?a=1&b=2').main.url, 'http://x/?a=1&b=2');
});

test('parse: empty values', () => {
  assert.deepEqual(parseIni('empty =\nalso =   \n'), { main: { empty: '', also: '' } });
});

test('parse: comment and blank lines are ignored', () => {
  assert.deepEqual(parseIni('# comment\n; another\n\n   # indented\n\t; tabbed\nk = v\n'), { main: { k: 'v' } });
});

test('parse: CRLF line endings', () => {
  assert.deepEqual(parseIni('a = 1\r\n[s]\r\nb = "q"\r\nc = x \\\r\n  y\r\n'), { main: { a: '1' }, s: { b: 'q', c: 'x y' } });
});

test('parse: a byte order mark is ignored', () => {
  assert.deepEqual(parseIni('\uFEFF[s]\nk = v'), { s: { k: 'v' } });
  assert.deepEqual(parseIni('\uFEFFk = v'), { main: { k: 'v' } });
});

test('parse: section names and keys are lowercased', () => {
  const c = parseIni('[Server]\nPort = 1\n[SERVER]\nHost = h');
  assert.deepEqual(c, { server: { port: '1', host: 'h' } });
});

test('parse: header spacing and empty sections', () => {
  const c = parseIni('[ db ]\n[cache-2]\n[a_b]');
  assert.deepEqual(c, { db: {}, 'cache-2': {}, a_b: {} });
  assert.deepEqual(Object.keys(c), ['db', 'cache-2', 'a_b']);
});

test('parse: keys before the first header go to main', () => {
  assert.deepEqual(parseIni('a = 1\n[s]\nb = 2\n[main]\nc = 3'), { main: { a: '1', c: '3' }, s: { b: '2' } });
  assert.deepEqual(Object.keys(parseIni('[s]\nb = 2')), ['s']);
  assert.deepEqual(parseIni('# only comments\n'), {});
});

test('parse: a repeated header continues the section', () => {
  const c = parseIni('[a]\nx = 1\n[b]\ny = 2\n[a]\nz = 3');
  assert.deepEqual(c, { a: { x: '1', z: '3' }, b: { y: '2' } });
  assert.deepEqual(Object.keys(c), ['a', 'b']);
  assert.deepEqual(Object.keys(c.a), ['x', 'z']);
});

test('parse: invalid section headers', () => {
  for (const bad of ['[a b]', '[]', '[x] y', '[x] # comment', '[x', '[a.b]']) throwsConfig(() => parseIni(`ok = 1\n${bad}\n`), '<input>:2: invalid section header');
});

test('parse: a line without = is an error', () => {
  throwsConfig(() => parseIni('a = 1\njust words\n'), '<input>:2: expected key = value');
});

test('parse: invalid keys', () => {
  for (const bad of ['1abc = x', 'a b = x', '= x', 'a.b = x', 'k[] [] = x']) throwsConfig(() => parseIni(`[s]\n${bad}`), '<input>:2: invalid key');
  assert.deepEqual(parseIni('_k-2 = v'), { main: { '_k-2': 'v' } });
});

test('parse: inline comments on unquoted values', () => {
  const c = parseIni('a = red #1\nb = red#1\nc = x ; note\nd = #all comment\ne = semi;colon\nf = tab\t# c');
  assert.deepEqual(c.main, { a: 'red', b: 'red#1', c: 'x', d: '', e: 'semi;colon', f: 'tab' });
});

test('parse: double-quoted values keep spaces and comment characters', () => {
  const c = parseIni('a = "  padded  "\nb = "x # not a comment ; nor this"\nc = ""');
  assert.deepEqual(c.main, { a: '  padded  ', b: 'x # not a comment ; nor this', c: '' });
});

test('parse: escapes in double quotes', () => {
  const c = parseIni('a = "say \\"hi\\""\nb = "back\\\\slash"\nc = "l1\\nl2\\tend"');
  assert.deepEqual(c.main, { a: 'say "hi"', b: 'back\\slash', c: 'l1\nl2\tend' });
});

test('parse: an unknown escape is an error', () => {
  throwsConfig(() => parseIni('ok = 1\na = "bad \\q"'), '<input>:2: invalid escape \\q');
  throwsConfig(() => parseIni('a = "\\$x"'), '<input>:1: invalid escape \\$');
});

test('parse: unterminated strings', () => {
  throwsConfig(() => parseIni('a = "open'), '<input>:1: unterminated string');
  throwsConfig(() => parseIni("x = 1\nb = 'open"), '<input>:2: unterminated string');
  throwsConfig(() => parseIni('a = "ends in an escaped quote\\"'), '<input>:1: unterminated string');
});

test('parse: text after a closing quote', () => {
  throwsConfig(() => parseIni('a = "x" y'), '<input>:1: unexpected text after string');
  throwsConfig(() => parseIni("a = 'it''"), '<input>:1: unexpected text after string');
  assert.deepEqual(parseIni('a = "x" # ok\nb = "y";ok\nc = "z"   \nd = \'w\' ; fine').main, { a: 'x', b: 'y', c: 'z', d: 'w' });
});

test('parse: single-quoted values are literal', () => {
  const c = parseIni("a = 'C:\\path\\n'\nb = '  # kept ; '\nc = 'say \"hi\"'");
  assert.deepEqual(c.main, { a: 'C:\\path\\n', b: '  # kept ; ', c: 'say "hi"' });
});

test('parse: line continuation joins the pieces with spaces', () => {
  const c = parseIni('hosts = alpha \\\n        beta \\   # a comment\n        gamma\nnext = 1');
  assert.deepEqual(c.main, { hosts: 'alpha beta gamma', next: '1' });
});

test('parse: continuation lines are raw value text', () => {
  const c = parseIni('cmd = run \\\n[x] = y\nv = a \\\n  \\\n   b\nw = c\\\n# d');
  assert.deepEqual(c.main, { cmd: 'run [x] = y', v: 'a b', w: 'c' });
});

test('parse: a continuation at the end of the input is an error', () => {
  throwsConfig(() => parseIni('a = 1\nb = x \\'), '<input>:2: continuation at end of input');
  throwsConfig(() => parseIni('b = x \\\n  y \\'), '<input>:1: continuation at end of input');
});

test('parse: quoted values do not continue', () => {
  const c = parseIni('a = "x \\\\"\nb = 2\nc = \'y \\\'\nd = 3');
  assert.deepEqual(c.main, { a: 'x \\', b: '2', c: 'y \\', d: '3' });
});

test('parse: lists', () => {
  const c = parseIni('[s]\nhosts[] = a\nHosts[] = "b c"\nhosts[] =\nhosts[] = d # comment\none[] = x');
  assert.deepEqual(c.s, { hosts: ['a', 'b c', '', 'd'], one: ['x'] });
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

test('parse: errors are ConfigErrors with file and line', () => {
  let err;
  try {
    parseIni('a = 1\n\n[bad', 'app.ini');
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ConfigError);
  assert.equal(err.message, 'app.ini:3: invalid section header');
  assert.equal(err.file, 'app.ini');
  assert.equal(err.line, 3);
  assert.equal(err.reason, 'invalid section header');
});

test('interpolate: same-section reference', () => {
  assert.deepEqual(interpolate({ s: { host: 'h', url: 'http://${host}/' } }), { s: { host: 'h', url: 'http://h/' } });
});

test('interpolate: cross-section reference', () => {
  const c = interpolate({ db: { host: 'db1', port: '5432' }, app: { dsn: 'pg://${db.host}:${db.port}' } });
  assert.equal(c.app.dsn, 'pg://db1:5432');
});

test('interpolate: references are case-insensitive', () => {
  assert.equal(interpolate({ server: { port: '80' }, app: { u: ':${Server.PORT}', v: '${APP.u}' } }).app.v, ':80');
});

test('interpolate: chained and forward references', () => {
  const c = interpolate({ a: { x: '${y}-x', y: '${b.z}-y' }, b: { z: 'z' } });
  assert.deepEqual(c, { a: { x: 'z-y-x', y: 'z-y' }, b: { z: 'z' } });
});

test('interpolate: list items are expanded and lists join with commas', () => {
  const c = interpolate({ s: { h: 'n', list: ['${h}1', '${h}2'], all: '[${list}]' } });
  assert.deepEqual(c.s, { h: 'n', list: ['n1', 'n2'], all: '[n1,n2]' });
});

test('interpolate: environment variables', () => {
  const c = interpolate({ s: { home: '${env:HOME}/x', e: '<${env:EMPTY}>' } }, { HOME: '/root', EMPTY: '' });
  assert.deepEqual(c.s, { home: '/root/x', e: '<>' });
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

test('interpolate: dollar escapes', () => {
  const c = interpolate({ s: { a: '$$', b: '$${x}', c: 'price $5', d: 'a$', e: '$$$$', x: 'X' } });
  assert.deepEqual(c.s, { a: '$', b: '${x}', c: 'price $5', d: 'a$', e: '$$', x: 'X' });
});

test('interpolate: an unterminated reference is an error', () => {
  throwsConfig(() => interpolate({ s: { host: 'h', k: 'x ${host' } }), 's.k: unterminated reference');
});

test('interpolate: invalid references', () => {
  throwsConfig(() => interpolate({ s: { k: '${}' } }), 's.k: invalid reference ${}');
  throwsConfig(() => interpolate({ s: { k: '${a b}' } }), 's.k: invalid reference ${a b}');
  throwsConfig(() => interpolate({ s: { k: '${a.b.c}' } }), 's.k: invalid reference ${a.b.c}');
});

test('interpolate: unknown references', () => {
  throwsConfig(() => interpolate({ server: { host: 'h', url: '${hots}' } }), 'server.url: unknown reference server.hots');
  throwsConfig(() => interpolate({ s: { k: '${Nowhere.Key}' } }), 's.k: unknown reference nowhere.key');
});

test('interpolate: circular references', () => {
  throwsConfig(() => interpolate({ a: { x: '${y}', y: '${x}' } }), 'a.y: circular reference a.x -> a.y -> a.x');
  throwsConfig(() => interpolate({ a: { x: '<${x}>' } }), 'a.x: circular reference a.x -> a.x');
  throwsConfig(() => interpolate({ a: { x: '${b.y}' }, b: { y: '${c.z}' }, c: { z: '${a.x}' } }), 'c.z: circular reference a.x -> b.y -> c.z -> a.x');
  throwsConfig(() => interpolate({ a: { start: '${x}', x: '${y}', y: '${x}' } }), 'a.y: circular reference a.x -> a.y -> a.x');
});

test('interpolate: the error names the key holding the bad reference', () => {
  throwsConfig(() => interpolate({ a: { x: '${y}', y: 'v ${missing}' } }), 'a.y: unknown reference a.missing');
});

test('interpolate: the input is not modified', () => {
  const input = { s: { h: 'n', u: '${h}', l: ['${h}'] } };
  const copy = JSON.parse(JSON.stringify(input));
  const out = interpolate(input);
  assert.deepEqual(input, copy);
  assert.notEqual(out, input);
  assert.notEqual(out.s, input.s);
});

test('interpolate: plain values and order are kept', () => {
  const out = interpolate({ z: { b: 'x', a: ['1', '2'], e: '' }, y: {} });
  assert.deepEqual(out, { z: { b: 'x', a: ['1', '2'], e: '' }, y: {} });
  assert.deepEqual(Object.keys(out), ['z', 'y']);
  assert.deepEqual(Object.keys(out.z), ['b', 'a', 'e']);
});

test('load: a single source', () => {
  assert.deepEqual(loadConfig({ sources: [{ name: 'a.ini', text: '[s]\nk = v\nl[] = 1' }] }), { s: { k: 'v', l: ['1'] } });
});

test('load: later sources override key by key', () => {
  const c = load(['[server]\nhost = a\nport = 1\n[log]\nlevel = info', '[server]\nport = 2\nextra = yes\n[cache]\nx = y']);
  assert.deepEqual(c, { server: { host: 'a', port: '2', extra: 'yes' }, log: { level: 'info' }, cache: { x: 'y' } });
  assert.deepEqual(Object.keys(c), ['server', 'log', 'cache']);
  assert.deepEqual(Object.keys(c.server), ['host', 'port', 'extra']);
});

test('load: lists are replaced, not concatenated', () => {
  assert.deepEqual(load(['h[] = a\nh[] = b', 'h[] = c']).main.h, ['c']);
  assert.equal(load(['h[] = a', 'h = z']).main.h, 'z');
  assert.deepEqual(load(['h = z', 'h[] = a']).main.h, ['a']);
});

test('load: parse errors name the source', () => {
  throwsConfig(() => loadConfig({ sources: [{ name: 'base.ini', text: 'ok = 1' }, { name: 'local.ini', text: 'a = 1\nbad' }] }), 'local.ini:2: expected key = value');
});

test('load: interpolation sees the merged sources', () => {
  const c = load(['[db]\nhost = db1\n[app]\ndsn = pg://${db.host}/x', '[db]\nhost = db2']);
  assert.equal(c.app.dsn, 'pg://db2/x');
});

test('load: environment overrides', () => {
  const c = load(['[server]\nport = 8080\nhost = h'], { APP__SERVER__PORT: '9090', APP__SERVER__MAX_CONN: '5', APP__CACHE__TTL: '60', HOME: '/root' });
  assert.deepEqual(c, { server: { port: '9090', host: 'h', max_conn: '5' }, cache: { ttl: '60' } });
});

test('load: environment names that do not fit are ignored', () => {
  const env = { APP__PORT: '1', APP__A__B__C: '2', APP____X: '3', APP__S__: '4', app__s__k: '6', APPX__S__K: '7', OTHER: '8' };
  const c = load(['[s]\nk = v'], env);
  assert.deepEqual(c, { s: { k: 'v' } });
});

test('load: environment overrides of list keys are split', () => {
  const c = load(['hosts[] = a\nplain = 1'], { APP__MAIN__HOSTS: ' x, y ,,z ', APP__MAIN__PLAIN: '1, 2' });
  assert.deepEqual(c.main, { hosts: ['x', 'y', 'z'], plain: '1, 2' });
});

test('load: environment override values are interpolated', () => {
  const c = load(['[s]\nhost = h\nurl = none'], { APP__S__URL: 'http://${s.host}:${env:PORT:-80}' });
  assert.equal(c.s.url, 'http://h:80');
});

test('load: environment variables apply in name order', () => {
  assert.equal(load(['[s]\nk = file'], { APP__S__k: 'second', APP__S__K: 'first' }).s.k, 'second');
  assert.equal(load(['[s]\nk = file'], { APP__S__K: 'first', APP__S__k: 'second' }).s.k, 'second');
});

test('load: a custom prefix', () => {
  const c = load(['[db]\nhost = h'], { SVC__DB__HOST: 'svc', APP__DB__HOST: 'app' }, { prefix: 'SVC' });
  assert.equal(c.db.host, 'svc');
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

test('load: references to the env option', () => {
  assert.equal(load(['home = ${env:HOME}'], { HOME: '/h' }).main.home, '/h');
});

// ---- run ----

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
