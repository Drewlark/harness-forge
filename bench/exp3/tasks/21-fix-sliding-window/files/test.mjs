import assert from 'node:assert/strict';
import { createRateLimiter } from './ratelimit.mjs';

let t = 0;
const limiter = createRateLimiter({ limit: 3, windowMs: 1000, now: () => t });
const at = (time, key) => {
  t = time;
  return limiter.tryAcquire(key);
};

assert.equal(at(0, 'a').allowed, true);
assert.equal(at(10, 'a').allowed, true);
assert.equal(at(20, 'a').allowed, true);
assert.equal(at(30, 'a').allowed, false);
assert.equal(at(30, 'b').allowed, true);

assert.throws(() => createRateLimiter({ limit: 0, windowMs: 1000 }), RangeError);
assert.throws(() => createRateLimiter({ limit: 2.5, windowMs: 1000 }), RangeError);
assert.throws(() => createRateLimiter({ limit: 3, windowMs: 0 }), RangeError);

let u = 0;
const one = createRateLimiter({ limit: 1, windowMs: 1000, now: () => u });
u = 0;
assert.equal(one.tryAcquire('k').allowed, true);
u = 1000;
assert.equal(one.tryAcquire('k').allowed, true);
u = 1999;
assert.equal(one.tryAcquire('k').allowed, false);

u = 3500;
assert.equal(one.tryAcquire('k').allowed, true);
assert.equal(one.tryAcquire('x').allowed, true);
one.reset('k');
assert.equal(one.tryAcquire('k').allowed, true);
assert.equal(one.tryAcquire('x').allowed, false);

console.log('ok');
