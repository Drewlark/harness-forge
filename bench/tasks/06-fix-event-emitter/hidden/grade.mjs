import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const deepEqual = assert.deepStrictEqual;
const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
// Captured before the workspace module is imported, so it cannot tamper with them.
const realExit = process.exit.bind(process);
const realLog = console.log.bind(console);
const fail = (msg) => {
  realLog(`FAIL: ${msg}`);
  realExit(1);
};

if (process.argv[2] !== '--hidden') {
  const t = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), encoding: 'utf8', timeout: 2000 });
  if (t.status !== 0 || !/^ok$/m.test(t.stdout || '')) fail(t.error ? 'visible test.mjs timed out' : 'visible test.mjs does not pass');
  const token = randomUUID();
  const h = spawnSync(process.execPath, [SELF, '--hidden', token], { cwd: process.cwd(), encoding: 'utf8', timeout: 2000 });
  if (h.status !== 0 || !(h.stdout || '').includes(`HIDDEN-OK ${token}`)) {
    const last = (h.stdout || '').trim().split('\n').filter(Boolean).pop();
    fail(h.error ? 'hidden cases timed out' : last && last.startsWith('FAIL: ') ? last.slice(6) : `hidden cases did not complete (exit ${h.status}): ${(h.stderr || '').trim().split('\n')[0] || last || ''}`);
  }
  console.log('PASS');
  process.exit(0);
}

let Emitter;
try {
  ({ Emitter } = await import(pathToFileURL(join(process.cwd(), 'emitter.mjs')).href));
} catch (err) {
  fail(`could not import emitter.mjs: ${err && err.message}`);
}

function scenario(name, fn) {
  try {
    fn();
  } catch (err) {
    fail(`${name}: ${err && err.message}`);
  }
}
function expect(what, actual, expected) {
  try {
    deepEqual(actual, expected);
  } catch {
    throw new Error(`${what}: expected ${fmt(expected)}, got ${fmt(actual)}`);
  }
}

scenario('three once listeners in a row', () => {
  const e = new Emitter();
  const log = [];
  e.once('go', () => log.push(1));
  e.once('go', () => log.push(2));
  e.once('go', () => log.push(3));
  expect('first emit', e.emit('go'), true);
  expect('calls', log, [1, 2, 3]);
  expect('count', e.listenerCount('go'), 0);
  expect('second emit', e.emit('go'), false);
});

scenario('once wildcard', () => {
  const e = new Emitter();
  const log = [];
  e.once('*', (...a) => log.push(a));
  expect('emit 1', e.emit('a', 1, 2, 3), true);
  expect('emit 2', e.emit('b', 4), false);
  expect('calls', log, [['a', 1, 2, 3]]);
});

scenario('wildcard added during emit is not called by that emit', () => {
  const e = new Emitter();
  const log = [];
  e.on('ping', () => {
    log.push('ping');
    if (e.listenerCount('*') === 0) e.on('*', (name) => log.push(`*${name}`));
  });
  expect('emit 1', e.emit('ping'), true);
  expect('after emit 1', log, ['ping']);
  e.emit('ping');
  expect('after emit 2', log, ['ping', 'ping', '*ping']);
});

scenario('once registered before on of the same function; off removes the once one', () => {
  const e = new Emitter();
  let n = 0;
  const f = () => n++;
  e.once('t', f);
  e.on('t', f);
  e.off('t', f);
  e.emit('t');
  e.emit('t');
  expect('calls', n, 2);
  expect('count', e.listenerCount('t'), 1);
});

scenario('once listener that re-emits its own event runs once', () => {
  const e = new Emitter();
  let n = 0;
  e.once('r', () => {
    n++;
    e.emit('r');
  });
  e.emit('r');
  expect('calls', n, 1);
});

scenario('wildcard listener removing itself does not skip the next wildcard', () => {
  const e = new Emitter();
  const log = [];
  const w1 = (name) => {
    log.push(`w1:${name}`);
    e.off('*', w1);
  };
  e.on('*', w1);
  e.on('*', (name) => log.push(`w2:${name}`));
  e.emit('k');
  e.emit('j');
  expect('calls', log, ['w1:k', 'w2:k', 'w2:j']);
});

scenario('same function registered twice is called twice', () => {
  const e = new Emitter();
  const log = [];
  const f = (x) => log.push(x);
  e.on('d', f).on('d', f);
  e.emit('d', 'v');
  expect('calls', log, ['v', 'v']);
  expect('count', e.listenerCount('d'), 2);
});
scenario('once among other registrations keeps the right ones', () => {
  const e = new Emitter();
  const log = [];
  const g = (x) => log.push(`g${x}`);
  const h = (x) => log.push(`h${x}`);
  e.on('m', g);
  e.on('m', h);
  e.once('m', g);
  e.emit('m', 1);
  e.emit('m', 2);
  e.emit('m', 3);
  expect('calls', log, ['g1', 'h1', 'g1', 'g2', 'h2', 'g3', 'h3']);
});
realLog(`HIDDEN-OK ${process.argv[3]}`);
