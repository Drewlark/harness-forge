import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v);
let total = 0;
let failed = 0;

function check(name, fn) {
  total++;
  try {
    fn();
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n  ${String(err && err.message).split('\n')[0]}`);
  }
}

// assert helper that reports expected vs actual
function is(actual, expected, what) {
  assert.deepStrictEqual(actual, expected, `${what}: expected ${fmt(expected)}, got ${fmt(actual)}`);
}

function throwsRange(fn, what) {
  let actual;
  try {
    actual = fn();
  } catch (e) {
    assert.ok(e instanceof RangeError, `${what}: expected RangeError, but threw ${e && e.name}: ${e && e.message}`);
    return;
  }
  assert.fail(`${what}: expected RangeError, got ${fmt(actual)}`);
}

let RateLimiter;
try {
  ({ RateLimiter } = await import('./ratelimiter.mjs'));
} catch (err) {
  console.log(`FAIL import ratelimiter.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

function make(capacity, refillPerSec, start = 1000) {
  const clock = { t: start };
  const rl = new RateLimiter({ capacity, refillPerSec, now: () => clock.t });
  return { rl, clock };
}

check('starts full', () => {
  const { rl } = make(4, 2);
  is(rl.available, 4, 'available');
  is(rl.tryRemove(4), true, 'tryRemove(4)');
  is(rl.tryRemove(), false, 'tryRemove() on empty bucket');
  is(rl.available, 0, 'available after emptying');
});

check('refills continuously', () => {
  const { rl, clock } = make(4, 2);
  rl.tryRemove(4);
  clock.t += 500;
  is(rl.available, 1, 'available after 500ms at 2/s');
  is(rl.tryRemove(), true, 'tryRemove()');
  is(rl.available, 0, 'available after removal');
  clock.t += 250;
  is(rl.available, 0.5, 'available after 250ms more');
});

check('never exceeds capacity', () => {
  const { rl, clock } = make(4, 2);
  rl.tryRemove(1);
  clock.t += 60_000;
  is(rl.available, 4, 'available after a long idle');
  is(rl.tryRemove(4), true, 'tryRemove(4)');
  is(rl.tryRemove(0.5), false, 'tryRemove(0.5)');
});

check('failed tryRemove removes nothing and does not double-count refill', () => {
  const { rl, clock } = make(1, 1);
  rl.tryRemove(1);
  clock.t += 500;
  is(rl.tryRemove(), false, 'first tryRemove at +500ms');
  is(rl.tryRemove(), false, 'second tryRemove at +500ms');
  is(rl.available, 0.5, 'available at +500ms');
  clock.t += 500;
  is(rl.tryRemove(), true, 'tryRemove at +1000ms');
});

check('fractional removals', () => {
  const { rl } = make(4, 2);
  is(rl.tryRemove(0.5), true, 'tryRemove(0.5)');
  is(rl.available, 3.5, 'available');
  is(rl.tryRemove(3.5), true, 'tryRemove(3.5)');
  is(rl.available, 0, 'available');
});

check('timeUntil', () => {
  const { rl, clock } = make(4, 2);
  is(rl.timeUntil(4), 0, 'timeUntil(4) when full');
  rl.tryRemove(4);
  is(rl.timeUntil(), 500, 'timeUntil()');
  is(rl.timeUntil(3), 1500, 'timeUntil(3)');
  clock.t += 250;
  is(rl.timeUntil(1), 250, 'timeUntil(1) after 250ms');
  is(rl.available, 0.5, 'timeUntil must not remove tokens');
});

check('timeUntil rounds up to whole ms', () => {
  const { rl } = make(1, 3);
  rl.tryRemove(1);
  is(rl.timeUntil(1), 334, 'timeUntil(1) at 3 tokens/s');
});

check('clock going backwards adds nothing', () => {
  const { rl, clock } = make(2, 1);
  rl.tryRemove(2);
  clock.t += 1000;
  is(rl.available, 1, 'available at +1000ms');
  clock.t -= 500;
  is(rl.available, 1, 'available after clock moved back 500ms');
  clock.t += 1000;
  is(rl.available, 1.5, 'available 500ms after the latest time seen');
});

check('request larger than capacity or non-positive throws RangeError', () => {
  const { rl } = make(4, 2);
  throwsRange(() => rl.tryRemove(5), 'tryRemove(5)');
  throwsRange(() => rl.timeUntil(5), 'timeUntil(5)');
  throwsRange(() => rl.tryRemove(0), 'tryRemove(0)');
  throwsRange(() => rl.tryRemove(-1), 'tryRemove(-1)');
  throwsRange(() => rl.tryRemove(NaN), 'tryRemove(NaN)');
  is(rl.available, 4, 'available after invalid requests');
});

check('invalid options throw RangeError', () => {
  throwsRange(() => new RateLimiter({ capacity: 0, refillPerSec: 1 }), 'capacity 0');
  throwsRange(() => new RateLimiter({ capacity: 5, refillPerSec: -1 }), 'refillPerSec -1');
  throwsRange(() => new RateLimiter({ capacity: Infinity, refillPerSec: 1 }), 'capacity Infinity');
  throwsRange(() => new RateLimiter({ refillPerSec: 1 }), 'missing capacity');
});

check('defaults to Date.now', () => {
  const rl = new RateLimiter({ capacity: 3, refillPerSec: 1 });
  is(rl.tryRemove(), true, 'tryRemove()');
  is(rl.tryRemove(2), true, 'tryRemove(2)');
  is(rl.tryRemove(), false, 'tryRemove() on empty bucket');
});

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
