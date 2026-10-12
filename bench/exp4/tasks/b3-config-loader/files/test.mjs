import assert from 'node:assert/strict';
import { coerce } from './coerce.mjs';
import { get, loadConfig } from './load.mjs';
import { parseIni } from './parse.mjs';

const TEXT = [
  '# demo config',
  'name = demo',
  'debug = false',
  '',
  '[server]',
  'host = 0.0.0.0',
  '  port = 8080  ',
  '[db]',
  'url = postgres://localhost/demo',
].join('\n');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('parseIni', () => {
  assert.deepEqual(parseIni(TEXT), {
    name: 'demo',
    debug: 'false',
    server: { host: '0.0.0.0', port: '8080' },
    db: { url: 'postgres://localhost/demo' },
  });
});

test('coerce', () => {
  assert.equal(coerce('true'), true);
  assert.equal(coerce('false'), false);
  assert.equal(coerce('42'), 42);
  assert.equal(coerce('-7'), -7);
  assert.equal(coerce('hello'), 'hello');
  assert.equal(coerce('0.0.0.0'), '0.0.0.0');
});

test('loadConfig coerces and merges over defaults', () => {
  const defaults = { name: 'app', retries: 3, server: { port: 80, timeout: 30 } };
  const config = loadConfig(TEXT, { defaults });
  assert.deepEqual(config, {
    name: 'demo',
    retries: 3,
    debug: false,
    server: { host: '0.0.0.0', port: 8080, timeout: 30 },
    db: { url: 'postgres://localhost/demo' },
  });
  assert.deepEqual(defaults.server, { port: 80, timeout: 30 });
});

test('get', () => {
  const config = loadConfig(TEXT);
  assert.equal(get(config, 'server.port'), 8080);
  assert.equal(get(config, 'name'), 'demo');
  assert.equal(get(config, 'server.missing', 'x'), 'x');
  assert.equal(get(config, 'nope.deeper', 5), 5);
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
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
