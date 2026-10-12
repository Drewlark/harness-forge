import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let Emitter;
try {
  ({ Emitter } = await import('./emitter.mjs'));
} catch (err) {
  console.log(`FAIL import emitter.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

function check(name, fn) {
  total++;
  try {
    fn();
    passed++;
  } catch (err) {
    console.log(`FAIL ${name}\n  ${err && err.message}`);
  }
}
function expect(what, actual, expected) {
  try {
    assert.deepStrictEqual(actual, expected);
  } catch {
    throw new Error(`${what}: expected ${fmt(expected)}, got ${fmt(actual)}`);
  }
}

check('listeners run in order with args and this', () => {
  const e = new Emitter();
  const log = [];
  e.on('x', function (a, b) {
    log.push(['first', a, b, this === e]);
  });
  e.on('x', (a, b) => log.push(['second', a, b]));
  e.emit('x', 1, 2);
  expect('calls', log, [['first', 1, 2, true], ['second', 1, 2]]);
});

check('emit return value', () => {
  const e = new Emitter();
  expect('no listeners', e.emit('nothing'), false);
  e.on('a', () => {});
  expect('with listener', e.emit('a'), true);
  expect('other event', e.emit('b'), false);
});

check('emit returns true when only a wildcard listener is called', () => {
  const e = new Emitter();
  e.on('*', () => {});
  expect('emit', e.emit('anything'), true);
});

check('emit returns true when only a once listener is called', () => {
  const e = new Emitter();
  e.once('a', () => {});
  expect('first emit', e.emit('a'), true);
  expect('second emit', e.emit('a'), false);
});

check('wildcard gets event name and args, after specific listeners', () => {
  const e = new Emitter();
  const log = [];
  e.on('*', (...a) => log.push(['*', ...a]));
  e.on('save', (...a) => log.push(['save', ...a]));
  e.emit('save', 'doc', 3);
  expect('calls', log, [['save', 'doc', 3], ['*', 'save', 'doc', 3]]);
});

check('once is called only once', () => {
  const e = new Emitter();
  let n = 0;
  e.once('t', () => n++);
  expect('count before', e.listenerCount('t'), 1);
  e.emit('t');
  e.emit('t');
  expect('calls', n, 1);
  expect('count after', e.listenerCount('t'), 0);
});

check('once does not remove a different registration of the same function', () => {
  const e = new Emitter();
  let n = 0;
  const f = () => n++;
  e.on('t', f);
  e.once('t', f);
  e.emit('t');
  expect('calls after first emit', n, 2);
  expect('count after first emit', e.listenerCount('t'), 1);
  e.emit('t');
  expect('calls after second emit', n, 3);
  expect('count after second emit', e.listenerCount('t'), 1);
  e.emit('t');
  expect('calls after third emit', n, 4);
});

check('listener after a once listener still runs', () => {
  const e = new Emitter();
  const log = [];
  e.once('t', () => log.push('once'));
  e.on('t', () => log.push('on'));
  e.emit('t');
  expect('calls', log, ['once', 'on']);
});

check('off removes the earliest registration', () => {
  const e = new Emitter();
  const log = [];
  const f = (x) => log.push(x);
  e.on('t', f).on('t', f);
  expect('off returns this', e.off('t', f), e);
  e.emit('t', 'x');
  expect('calls', log, ['x']);
  expect('off unknown returns this', e.off('nope', f), e);
});

check('off removes a once registration', () => {
  const e = new Emitter();
  let n = 0;
  const f = () => n++;
  e.once('t', f);
  e.off('t', f);
  expect('emit', e.emit('t'), false);
  expect('calls', n, 0);
});

check('listener removing itself during emit does not skip the next one', () => {
  const e = new Emitter();
  const log = [];
  const a = () => {
    log.push('a');
    e.off('t', a);
  };
  e.on('t', a);
  e.on('t', () => log.push('b'));
  e.emit('t');
  expect('calls', log, ['a', 'b']);
});

check('removing a later listener during emit takes effect on the next emit', () => {
  const e = new Emitter();
  const log = [];
  const b = () => log.push('b');
  e.on('t', () => {
    log.push('a');
    e.off('t', b);
  });
  e.on('t', b);
  e.emit('t');
  e.emit('t');
  expect('calls', log, ['a', 'b', 'a']);
});

check('listener added during emit is not called by that emit', () => {
  const e = new Emitter();
  const log = [];
  e.on('t', () => {
    log.push('a');
    if (log.length === 1) e.on('t', () => log.push('late'));
  });
  e.emit('t');
  expect('first emit', log, ['a']);
  e.emit('t');
  expect('second emit', log, ['a', 'a', 'late']);
});

check('on/once return this; non-function throws TypeError', () => {
  const e = new Emitter();
  expect('on', e.on('a', () => {}), e);
  expect('once', e.once('a', () => {}), e);
  let threw = null;
  try {
    e.on('a', 'nope');
  } catch (err) {
    threw = err;
  }
  if (!(threw instanceof TypeError)) throw new Error(`expected TypeError, got ${threw ? threw.name : 'no error'}`);
});

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
