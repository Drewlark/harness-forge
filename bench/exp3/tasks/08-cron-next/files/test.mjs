import assert from 'node:assert/strict';
import { nextCron } from './cron.mjs';

const at = (expr, after) => nextCron(expr, new Date(after)).toISOString();

assert.equal(at('30 9 * * *', '2026-03-10T08:00:00Z'), '2026-03-10T09:30:00.000Z');
assert.equal(at('30 9 * * *', '2026-03-10T10:00:00Z'), '2026-03-11T09:30:00.000Z');

assert.equal(at('30 9 * * *', '2026-03-10T09:30:00Z'), '2026-03-11T09:30:00.000Z');
assert.equal(at('30 9 * * *', '2026-03-10T09:29:59Z'), '2026-03-10T09:30:00.000Z');

assert.equal(at('0 0 31 * *', '2026-04-01T00:00:00Z'), '2026-05-31T00:00:00.000Z');
assert.equal(at('0 0 1 1 *', '2026-06-15T00:00:00Z'), '2027-01-01T00:00:00.000Z');

assert.equal(at('0 8 * * 0', '2026-03-10T00:00:00Z'), '2026-03-15T08:00:00.000Z');

assert.equal(at('0 0 13 * 5', '2026-03-01T00:00:00Z'), '2026-03-06T00:00:00.000Z');

console.log('ok');
