import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

/** fn that fails `failures` times (with distinct Error objects) and then returns `value`. */
function flaky(failures, value = 'ok') {
  const calls = [];
  const errors = [];
  const fn = async (attempt) => {
    calls.push(attempt);
    if (calls.length <= failures) {
      const err = new Error(`fail ${calls.length}`);
      errors.push(err);
      throw err;
    }
    return value;
  };
  return { fn, calls, errors };
}

function recorder() {
  const waits = [];
  return { waits, sleep: async (ms) => { waits.push(ms); } };
}

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'retry.mjs')).href),
  behaviors: {
    core: async ({ retry }) => {
      const { fn, calls } = flaky(2, 'done');
      const { sleep } = recorder();
      assert.equal(await retry(fn, { attempts: 5, sleep }), 'done');
      assert.deepEqual(calls, [1, 2, 3]);
      const ok = flaky(0, 42);
      assert.equal(await retry(ok.fn, { sleep }), 42);
      assert.deepEqual(ok.calls, [1]);
      assert.equal(await retry(() => 'sync', { sleep }), 'sync');
    },
    'max-attempts': async ({ retry }) => {
      const a = flaky(10);
      await assert.rejects(retry(a.fn, { attempts: 4, sleep: recorder().sleep }));
      assert.deepEqual(a.calls, [1, 2, 3, 4]);
      const b = flaky(10);
      await assert.rejects(retry(b.fn, { attempts: 1, sleep: recorder().sleep }));
      assert.deepEqual(b.calls, [1]);
      const c = flaky(3);
      assert.equal(await retry(c.fn, { attempts: 4, sleep: recorder().sleep }), 'ok');
    },
    backoff: async ({ retry }) => {
      const r = recorder();
      assert.equal(await retry(flaky(3).fn, { attempts: 4, baseDelay: 100, factor: 2, sleep: r.sleep }), 'ok');
      assert.deepEqual(r.waits, [100, 200, 400]);
      const r2 = recorder();
      assert.equal(await retry(flaky(3).fn, { attempts: 10, baseDelay: 50, factor: 3, sleep: r2.sleep }), 'ok');
      assert.deepEqual(r2.waits, [50, 150, 450]);
    },
    cap: async ({ retry }) => {
      const capped = recorder();
      const uncapped = recorder();
      assert.equal(await retry(flaky(4).fn, { attempts: 5, baseDelay: 100, factor: 3, maxDelay: 500, sleep: capped.sleep }), 'ok');
      assert.equal(await retry(flaky(4).fn, { attempts: 5, baseDelay: 100, factor: 3, maxDelay: 1e9, sleep: uncapped.sleep }), 'ok');
      assert.deepEqual(capped.waits, uncapped.waits.map((w) => Math.min(w, 500)));
      assert.ok(capped.waits.includes(500) && capped.waits.every((w) => w <= 500), `waits ${capped.waits} should reach and never exceed 500`);
      const r2 = recorder();
      assert.equal(await retry(flaky(2).fn, { attempts: 5, baseDelay: 800, factor: 2, maxDelay: 500, sleep: r2.sleep }), 'ok');
      assert.deepEqual(r2.waits, [500, 500]);
    },
    'no-final-sleep': async ({ retry }) => {
      for (const attempts of [4, 1]) {
        const a = flaky(10);
        const r = recorder();
        await assert.rejects(retry(a.fn, { attempts, sleep: r.sleep }));
        assert.equal(r.waits.length, a.calls.length - 1, `${a.calls.length} failed calls should give ${a.calls.length - 1} sleeps, got ${r.waits.length}`);
      }
      const r3 = recorder();
      await retry(flaky(0).fn, { attempts: 3, sleep: r3.sleep });
      assert.equal(r3.waits.length, 0);
    },
    retryable: async ({ retry }) => {
      const fatal = new TypeError('fatal');
      const seen = [];
      const calls = [];
      const r = recorder();
      const fn = async (attempt) => {
        calls.push(attempt);
        throw attempt === 2 ? fatal : new Error('transient');
      };
      const retryIf = (error, attempt) => {
        seen.push(attempt);
        return !(error instanceof TypeError);
      };
      await assert.rejects(retry(fn, { attempts: 5, retryIf, sleep: r.sleep }), (e) => e === fatal);
      assert.deepEqual(calls, [1, 2]);
      assert.deepEqual(seen, [1, 2]);
      assert.equal(r.waits.length, 1);
    },
    'final-error': async ({ retry }) => {
      for (const attempts of [3, 1]) {
        const a = flaky(10);
        await assert.rejects(retry(a.fn, { attempts, sleep: recorder().sleep }), (e) => e === a.errors.at(-1));
      }
    },
    hook: async ({ retry }) => {
      const a = flaky(10);
      const events = [];
      const order = [];
      const waits = [];
      const sleep = async (ms) => { waits.push(ms); order.push('sleep'); };
      const onAttempt = (info) => { events.push(info); order.push(`hook ${info.attempt}`); };
      await assert.rejects(retry(a.fn, { attempts: 2, sleep, onAttempt }));
      assert.equal(events.length, a.calls.length);
      events.forEach((ev, i) => {
        const last = i === events.length - 1;
        assert.deepEqual(ev, { attempt: i + 1, error: a.errors[i], delay: last ? null : waits[i] });
        const sleepsBefore = order.slice(0, order.indexOf(`hook ${i + 1}`)).filter((x) => x === 'sleep').length;
        assert.equal(sleepsBefore, i, 'onAttempt must run after the attempt fails and before the sleep that follows it');
      });
      const evB = [];
      const rB = recorder();
      await retry(flaky(1).fn, { attempts: 3, sleep: rB.sleep, onAttempt: (i) => evB.push(i.delay) });
      assert.equal(evB.length, 1);
      assert.deepEqual(evB, rB.waits);
      const evC = [];
      await assert.rejects(retry(flaky(5).fn, { attempts: 3, retryIf: () => false, sleep: recorder().sleep, onAttempt: (i) => evC.push(i) }));
      assert.equal(evC.length, 1);
      assert.equal(evC[0].delay, null);
    },
    defaults: async ({ retry }) => {
      const run = async (options) => {
        const a = flaky(20);
        const r = recorder();
        await assert.rejects(retry(a.fn, { ...options, sleep: r.sleep }));
        return { calls: a.calls.length, waits: r.waits };
      };
      assert.deepEqual(await run({}), await run({ attempts: 3, baseDelay: 100, factor: 2, maxDelay: 10000 }));
      assert.deepEqual(await run({ attempts: 9, baseDelay: 1000 }), await run({ attempts: 9, baseDelay: 1000, factor: 2, maxDelay: 10000 }));
      assert.deepEqual(await run({ attempts: 2 }), await run({ attempts: 2, retryIf: () => true }));
    },
  },
});
