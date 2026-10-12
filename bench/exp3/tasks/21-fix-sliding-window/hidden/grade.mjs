import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

/** A limiter on a fake clock: `at(t, key)` sets the time to t and calls tryAcquire(key). */
function make(createRateLimiter, limit, windowMs) {
  let t = 0;
  const limiter = createRateLimiter({ limit, windowMs, now: () => t });
  const at = (time, key = 'k') => {
    t = time;
    return limiter.tryAcquire(key);
  };
  const setTime = (time) => {
    t = time;
  };
  return { limiter, at, setTime };
}

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'ratelimit.mjs')).href),
  behaviors: {
    core: ({ createRateLimiter }) => {
      const { at } = make(createRateLimiter, 3, 1000);
      assert.equal(at(0, 'a').allowed, true);
      assert.equal(at(10, 'a').allowed, true);
      assert.equal(at(20, 'a').allowed, true);
      assert.equal(at(30, 'a').allowed, false);
      assert.equal(at(30, 'b').allowed, true);
      assert.equal(at(2000, 'a').allowed, true);
    },
    options: ({ createRateLimiter }) => {
      for (const opts of [{ limit: 0, windowMs: 1000 }, { limit: -1, windowMs: 1000 }, { limit: 2.5, windowMs: 1000 }, { limit: '3', windowMs: 1000 }, { limit: 3, windowMs: 0 }, { limit: 3, windowMs: -5 }, { limit: 3, windowMs: NaN }, { limit: 3 }]) {
        assert.throws(() => createRateLimiter({ ...opts, now: () => 0 }), RangeError, JSON.stringify(opts));
      }
      assert.equal(typeof createRateLimiter({ limit: 1, windowMs: 0.5, now: () => 0 }).tryAcquire, 'function');
    },
    'window-boundary': ({ createRateLimiter }) => {
      const one = make(createRateLimiter, 1, 1000);
      assert.equal(one.at(0).allowed, true);
      assert.equal(one.at(1000).allowed, true);
      assert.equal(one.at(2000).allowed, true);
      assert.equal(one.at(2999).allowed, false);
      const two = make(createRateLimiter, 2, 1000);
      assert.equal(two.at(0).allowed, true);
      assert.equal(two.at(500).allowed, true);
      assert.equal(two.at(1000).allowed, true);
      assert.equal(two.at(1000).allowed, false);
    },
    'denied-not-counted': ({ createRateLimiter }) => {
      const one = make(createRateLimiter, 1, 1000);
      assert.equal(one.at(0).allowed, true);
      assert.equal(one.at(900).allowed, false);
      assert.equal(one.at(1500).allowed, true);
      const two = make(createRateLimiter, 2, 1000);
      assert.equal(two.at(0).allowed, true);
      assert.equal(two.at(10).allowed, true);
      assert.equal(two.at(500).allowed, false);
      assert.equal(two.at(999).allowed, false);
      assert.equal(two.at(1005).allowed, true);
    },
    remaining: ({ createRateLimiter }) => {
      const { at } = make(createRateLimiter, 3, 1000);
      assert.deepEqual(at(0), { allowed: true, remaining: 2, retryAfterMs: 0 });
      assert.equal(at(1).remaining, 1);
      assert.equal(at(2).remaining, 0);
      assert.equal(at(3).remaining, 0);
      assert.equal(at(1500).remaining, 2);
      assert.equal(at(1600, 'other').remaining, 2);
    },
    'retry-after': ({ createRateLimiter }) => {
      const two = make(createRateLimiter, 2, 1000);
      assert.equal(two.at(100).retryAfterMs, 0);
      assert.equal(two.at(400).retryAfterMs, 0);
      assert.deepEqual(two.at(700), { allowed: false, remaining: 0, retryAfterMs: 400 });
      assert.equal(two.at(1099).retryAfterMs, 1);
      const one = make(createRateLimiter, 1, 1000);
      one.at(0);
      assert.equal(one.at(250).retryAfterMs, 750);
    },
    reset: ({ createRateLimiter }) => {
      const { limiter, at } = make(createRateLimiter, 1, 1000);
      assert.equal(at(0, 'a').allowed, true);
      assert.equal(at(0, 'b').allowed, true);
      limiter.reset('a');
      limiter.reset('never-seen');
      assert.equal(at(10, 'a').allowed, true);
      assert.equal(at(10, 'b').allowed, false);
    },
    prune: ({ createRateLimiter }) => {
      const { limiter, at, setTime } = make(createRateLimiter, 5, 1000);
      at(0, 'a');
      at(600, 'b');
      setTime(1500);
      assert.equal(limiter.size(), 2);
      limiter.prune();
      assert.equal(limiter.size(), 1);
      setTime(1700);
      limiter.prune();
      assert.equal(limiter.size(), 0);
      assert.equal(at(1800, 'b').allowed, true);
      assert.equal(limiter.size(), 1);
    },
  },
});
