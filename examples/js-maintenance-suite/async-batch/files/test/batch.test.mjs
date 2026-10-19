import assert from 'node:assert/strict';
import { processAll } from '../batch.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
assert.deepEqual(await processAll([30, 10, 20], async (ms) => { await sleep(ms); return ms * 2; }), [60, 20, 40]);
