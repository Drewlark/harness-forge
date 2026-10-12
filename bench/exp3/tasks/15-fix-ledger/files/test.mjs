import assert from 'node:assert/strict';
import { Ledger, LedgerError } from './ledger.mjs';

const l = new Ledger();
l.open('alice');
l.open('bob');
l.deposit('alice', 10000, '2026-03-01');
l.withdraw('alice', 2500, '2026-03-02');
assert.equal(l.balance('alice'), 7500);

assert.throws(() => l.deposit('alice', 10.5, '2026-03-03'), LedgerError);
assert.throws(() => l.withdraw('alice', 0, '2026-03-03'), LedgerError);
assert.equal(l.balance('alice'), 7500);

l.transfer('alice', 'bob', 1500, '2026-03-04');
assert.equal(l.balance('alice'), 6000);
assert.equal(l.balance('bob'), 1500);
assert.deepEqual(l.history('bob').map((e) => [e.kind, e.amount]), [['transfer-in', 1500]]);
assert.throws(() => l.transfer('bob', 'bob', 100, '2026-03-05'), LedgerError);

assert.throws(() => l.transfer('alice', 'carol', 100, '2026-03-05'), LedgerError);
assert.equal(l.balance('alice'), 6000);

assert.throws(() => l.balance('carol'), LedgerError);
assert.throws(() => l.open('alice'), LedgerError);

console.log('ok');
