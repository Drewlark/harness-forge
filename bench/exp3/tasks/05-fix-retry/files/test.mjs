import assert from 'node:assert/strict';
import { retry } from './retry.mjs';

function failing(times) {
  const calls = [];
  const errors = [];
  const fn = async (attempt) => {
    calls.push(attempt);
    if (calls.length <= times) {
      const err = new Error(`fail ${calls.length}`);
      errors.push(err);
      throw err;
    }
    return 'ok';
  };
  return { fn, calls, errors };
}

const noSleep = async () => {};

// succeeds on the third call
const a = failing(2);
assert.equal(await retry(a.fn, { attempts: 5, sleep: noSleep }), 'ok');
assert.deepEqual(a.calls, [1, 2, 3]);

// at most `attempts` calls
const b = failing(10);
await assert.rejects(retry(b.fn, { attempts: 4, sleep: noSleep }));
assert.deepEqual(b.calls, [1, 2, 3, 4]);
const c = failing(10);
await assert.rejects(retry(c.fn, { attempts: 1, sleep: noSleep }));
assert.deepEqual(c.calls, [1]);

// exponential backoff
const waits = [];
await retry(failing(3).fn, { attempts: 4, baseDelay: 100, factor: 2, sleep: async (ms) => { waits.push(ms); } });
assert.deepEqual(waits, [100, 200, 400]);

// onAttempt after every failed attempt
const d = failing(10);
const events = [];
await assert.rejects(retry(d.fn, { attempts: 2, sleep: noSleep, onAttempt: (info) => events.push(info) }));
assert.deepEqual(events, [
  { attempt: 1, error: d.errors[0], delay: 100 },
  { attempt: 2, error: d.errors[1], delay: null },
]);

// leaving options out is the same as passing the defaults
async function run(options) {
  const f = failing(20);
  const waits = [];
  await assert.rejects(retry(f.fn, { ...options, sleep: async (ms) => { waits.push(ms); } }));
  return { calls: f.calls.length, waits };
}
assert.deepEqual(await run({}), await run({ attempts: 3, baseDelay: 100, factor: 2, maxDelay: 10000 }));
assert.deepEqual(await run({ attempts: 9, baseDelay: 1000 }), await run({ attempts: 9, baseDelay: 1000, factor: 2, maxDelay: 10000 }));

console.log('ok');
