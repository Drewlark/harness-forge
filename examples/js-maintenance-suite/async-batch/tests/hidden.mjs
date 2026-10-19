import assert from 'node:assert/strict';
const { processAll } = await import(process.env.WORKSPACE + '/batch.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
assert.deepEqual(await processAll([], async (x) => x), []);
assert.deepEqual(await processAll([30, 5, 20, 1], async (ms) => { await sleep(ms); return `v${ms}`; }), ['v30', 'v5', 'v20', 'v1']);

// limit is respected and the pool stays full (not fixed batches)
let inFlight = 0, maxInFlight = 0; const started = [];
const delays = [50, 10, 10, 10, 10, 50];
const t0 = Date.now();
const out = await processAll(delays.map((d, i) => ({ d, i })), async ({ d, i }) => {
  started.push(i); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  await sleep(d); inFlight--; return i;
}, 2);
assert.deepEqual(out, [0, 1, 2, 3, 4, 5]);
assert.equal(maxInFlight, 2, 'at most `limit` workers in flight');
// pool: item 0 (50ms) runs while 1..4 cycle through the other slot; batching by 2 would take ~150ms+
assert.ok(Date.now() - t0 < 140, `pool should stay full (took ${Date.now() - t0}ms)`);

// unlimited runs everything at once
inFlight = 0; maxInFlight = 0;
await processAll([1, 2, 3, 4, 5], async () => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await sleep(10); inFlight--; });
assert.equal(maxInFlight, 5);

// rejection
await assert.rejects(processAll([1, 2, 3], async (x) => { await sleep(5); if (x === 2) throw new Error('boom'); return x; }, 1), /boom/);
await assert.rejects(processAll([1, 2], async (x) => { if (x === 1) throw new TypeError('bad'); return x; }), TypeError);

// invalid limit throws synchronously
for (const bad of [0, -1, 1.5, NaN]) assert.throws(() => processAll([1], async (x) => x, bad), RangeError, String(bad));
console.log('hidden ok');
