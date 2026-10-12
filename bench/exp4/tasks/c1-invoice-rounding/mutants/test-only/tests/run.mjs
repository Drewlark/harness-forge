import assert from 'node:assert/strict';
import { formatMoney, roundCents, sumCents } from '../src/money.mjs';
import { lineTotal, render, totals } from '../src/invoice.mjs';

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
  }
}

test('formatMoney groups thousands', () => {
  assert.equal(formatMoney(1234.5), '$1,234.50');
  assert.equal(formatMoney(0), '$0.00');
});

test('roundCents rounds half up', () => {
  assert.equal(roundCents(1.004), 1);
  assert.equal(roundCents(0.125), 0.13);
  assert.equal(roundCents(1.005), 1); // 1.005 is 1.00499999... in binary
});

test('sumCents', () => {
  assert.equal(sumCents([0.1, 0.2]), 0.3);
});

test('lineTotal multiplies and rounds', () => {
  assert.equal(lineTotal({ description: 'Pens', price: 0.35, qty: 3 }), 1.05);
  assert.equal(lineTotal({ description: 'Tape', price: 1.255, qty: 1 }), 1.25);
  assert.throws(() => lineTotal({ description: 'x', price: 1, qty: 0 }));
});

test('totals with tax', () => {
  assert.deepEqual(totals([{ description: 'Desk', price: 100, qty: 1 }], 0.2), { subtotal: 100, tax: 20, total: 120 });
});

test('render', () => {
  const text = render([{ description: 'Desk', price: 1200, qty: 1 }], 0.1);
  assert.equal(text, 'Desk x1  $1,200.00\nSubtotal  $1,200.00\nTax  $120.00\nTotal  $1,320.00');
});

if (failed) {
  console.log(`\n${failed} failing`);
  process.exit(1);
}
console.log('\nall passing');
