import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const throwsLedger = (m, fn, what) => assert.throws(fn, (e) => e instanceof m.LedgerError, `${what} should throw LedgerError`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'ledger.mjs')).href),
  behaviors: {
    core: ({ Ledger }) => {
      const l = new Ledger();
      l.open('alice');
      l.deposit('alice', 10000, '2026-03-01');
      l.withdraw('alice', 2500, '2026-03-02');
      assert.equal(l.balance('alice'), 7500);
      l.deposit('alice', 1, '2026-03-03');
      assert.equal(l.balance('alice'), 7501);
    },
    amounts: (m) => {
      const l = new m.Ledger();
      l.open('a');
      l.deposit('a', 1000, '2026-01-01');
      for (const bad of [0, -5, 10.5, '100', NaN, Infinity]) {
        throwsLedger(m, () => l.deposit('a', bad, '2026-01-02'), `deposit(${String(bad)})`);
        throwsLedger(m, () => l.withdraw('a', bad, '2026-01-02'), `withdraw(${String(bad)})`);
      }
      assert.equal(l.balance('a'), 1000);
      assert.equal(l.history('a').length, 1);
    },
    overdraft: (m) => {
      const l = new m.Ledger();
      l.open('a', { overdraft: 5000 });
      l.deposit('a', 1000, '2026-01-01');
      l.withdraw('a', 6000, '2026-01-02');
      assert.equal(l.balance('a'), -5000);
      throwsLedger(m, () => l.withdraw('a', 1, '2026-01-03'), 'withdrawing below -overdraft');
      assert.equal(l.balance('a'), -5000);
      l.open('b');
      l.deposit('b', 300, '2026-01-01');
      throwsLedger(m, () => l.withdraw('b', 301, '2026-01-02'), 'overdrawing with default overdraft 0');
      l.withdraw('b', 300, '2026-01-02');
      assert.equal(l.balance('b'), 0);
      assert.equal(l.history('b').length, 2);
    },
    transfer: (m) => {
      const l = new m.Ledger();
      l.open('a');
      l.open('b');
      l.deposit('a', 1000, '2026-01-01');
      l.transfer('a', 'b', 400, '2026-01-02');
      assert.equal(l.balance('a'), 600);
      assert.equal(l.balance('b'), 400);
      assert.deepEqual(l.history('a').map((e) => [e.kind, e.amount]), [['deposit', 1000], ['transfer-out', -400]]);
      assert.deepEqual(l.history('b').map((e) => [e.kind, e.amount]), [['transfer-in', 400]]);
      throwsLedger(m, () => l.transfer('a', 'b', 700, '2026-01-03'), 'transfer beyond the overdraft limit');
      throwsLedger(m, () => l.transfer('a', 'a', 100, '2026-01-03'), 'transfer to the same account');
      assert.equal(l.balance('a'), 600);
    },
    'transfer-atomic': (m) => {
      const l = new m.Ledger();
      l.open('a');
      l.open('b');
      l.deposit('a', 1000, '2026-01-01');
      l.deposit('b', 50, '2026-01-01');
      throwsLedger(m, () => l.transfer('a', 'nobody', 100, '2026-01-02'), 'transfer to an unknown account');
      assert.equal(l.balance('a'), 1000);
      assert.equal(l.history('a').length, 1);
      throwsLedger(m, () => l.transfer('nobody', 'b', 100, '2026-01-02'), 'transfer from an unknown account');
      throwsLedger(m, () => l.transfer('b', 'a', 51, '2026-01-02'), 'transfer with insufficient funds');
      throwsLedger(m, () => l.transfer('a', 'b', 0, '2026-01-02'), 'transfer of 0');
      assert.equal(l.balance('a'), 1000);
      assert.equal(l.balance('b'), 50);
      assert.equal(l.history('b').length, 1);
    },
    'history-order': ({ Ledger }) => {
      const l = new Ledger();
      l.open('a');
      l.deposit('a', 100, '2026-01-05');
      l.deposit('a', 200, '2026-01-05');
      l.deposit('a', 300, '2026-01-02');
      l.deposit('a', 400, '2026-01-09');
      l.deposit('a', 500, '2026-01-05');
      assert.deepEqual(l.history('a').map((e) => e.amount), [300, 100, 200, 500, 400]);
      assert.deepEqual(l.history('a').map((e) => e.date), ['2026-01-02', '2026-01-05', '2026-01-05', '2026-01-05', '2026-01-09']);
    },
    'running-balance': ({ Ledger }) => {
      const l = new Ledger();
      l.open('a');
      l.deposit('a', 100, '2026-01-05');
      l.deposit('a', 50, '2026-01-02');
      assert.deepEqual(l.history('a').map((e) => e.balance), [50, 150]);
      l.withdraw('a', 30, '2026-01-03');
      l.deposit('a', 1000, '2026-02-01');
      assert.deepEqual(l.history('a').map((e) => e.balance), [50, 20, 120, 1120]);
      assert.deepEqual(l.history('a')[1], { date: '2026-01-03', kind: 'withdrawal', amount: -30, balance: 20 });
    },
    'balance-at': ({ Ledger }) => {
      const l = new Ledger();
      l.open('a');
      l.deposit('a', 100, '2026-01-01');
      l.deposit('a', 200, '2026-01-10');
      l.withdraw('a', 50, '2026-01-20');
      assert.equal(l.balanceAt('a', '2025-12-31'), 0);
      assert.equal(l.balanceAt('a', '2026-01-01'), 100);
      assert.equal(l.balanceAt('a', '2026-01-10'), 300);
      assert.equal(l.balanceAt('a', '2026-01-15'), 300);
      assert.equal(l.balanceAt('a', '2026-01-20'), 250);
    },
    'unknown-account': (m) => {
      const l = new m.Ledger();
      l.open('a');
      throwsLedger(m, () => l.deposit('ghost', 100, '2026-01-01'), 'deposit to an unknown account');
      throwsLedger(m, () => l.withdraw('ghost', 100, '2026-01-01'), 'withdraw from an unknown account');
      throwsLedger(m, () => l.balance('ghost'), 'balance of an unknown account');
      throwsLedger(m, () => l.balanceAt('ghost', '2026-01-01'), 'balanceAt of an unknown account');
      throwsLedger(m, () => l.history('ghost'), 'history of an unknown account');
      l.deposit('a', 100, '2026-01-01');
      throwsLedger(m, () => l.open('a'), 'opening an existing account');
      assert.equal(l.balance('a'), 100);
    },
  },
});
