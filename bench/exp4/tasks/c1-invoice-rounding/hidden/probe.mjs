// Behavior probe for c1-invoice-rounding, run in a child process with the workspace as cwd.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (p) => import(pathToFileURL(path.join(process.cwd(), p)).href);
const checks = {};
async function check(name, fn) {
  try {
    await fn();
    checks[name] = true;
  } catch (e) {
    checks[name] = String(e?.message ?? e).split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 300);
  }
}

let money, invoice;
await check('import', async () => {
  money = await load('src/money.mjs');
  invoice = await load('src/invoice.mjs');
});

await check('round-half-up', () => {
  const cases = [
    [1.005, 1.01], [1.255, 1.26], [0.285, 0.29], [4.015, 4.02], [0.145, 0.15], [5.015, 5.02], [0.575, 0.58],
    [16.005, 16.01], [1234.565, 1234.57], [99999.995, 100000], [2.675, 2.68], [8.345, 8.35], [0.125, 0.13],
  ];
  for (const [input, want] of cases) assert.equal(money.roundCents(input), want, `roundCents(${input})`);
});

await check('round-down-and-exact', () => {
  const cases = [[1.004, 1], [1.0049999, 1], [0.284, 0.28], [0, 0], [12, 12], [7.5, 7.5], [0.3000000000000001, 0.3], [19.99, 19.99], [3.14159, 3.14]];
  for (const [input, want] of cases) assert.equal(money.roundCents(input), want, `roundCents(${input})`);
});

await check('line-totals', () => {
  assert.equal(invoice.lineTotal({ description: 'a', price: 0.145, qty: 1 }), 0.15);
  assert.equal(invoice.lineTotal({ description: 'b', price: 1.255, qty: 1 }), 1.26);
  assert.equal(invoice.lineTotal({ description: 'c', price: 0.35, qty: 3 }), 1.05);
  assert.equal(invoice.lineTotal({ description: 'd', price: 2.5, qty: 4 }), 10);
  assert.throws(() => invoice.lineTotal({ description: 'e', price: 1, qty: 0 }));
});

await check('totals', () => {
  const lines = [{ description: 'a', price: 0.285, qty: 1 }, { description: 'b', price: 4.015, qty: 1 }];
  assert.deepEqual(invoice.totals(lines, 0.15), { subtotal: 4.31, tax: 0.65, total: 4.96 });
  assert.deepEqual(invoice.totals([{ description: 'Desk', price: 100, qty: 1 }], 0.2), { subtotal: 100, tax: 20, total: 120 });
  assert.deepEqual(invoice.totals([{ description: 'x', price: 10.05, qty: 1 }], 0.1), { subtotal: 10.05, tax: 1.01, total: 11.06 });
});

await check('render-and-format', () => {
  assert.equal(money.formatMoney(1234.5), '$1,234.50');
  assert.equal(money.sumCents([0.1, 0.2]), 0.3);
  assert.equal(
    invoice.render([{ description: 'Tape', price: 1.255, qty: 1 }, { description: 'Desk', price: 1200, qty: 1 }], 0.1),
    'Tape x1  $1.26\nDesk x1  $1,200.00\nSubtotal  $1,201.26\nTax  $120.13\nTotal  $1,321.39',
  );
});

console.log(`PROBE ${JSON.stringify({ checks })}`);
