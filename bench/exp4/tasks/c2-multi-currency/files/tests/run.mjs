import assert from 'node:assert/strict';
import { formatAmount, parseAmount } from '../src/money.mjs';
import { byLabel, summarize } from '../src/report.mjs';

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

test('formatAmount', () => {
  assert.equal(formatAmount(123456), '$1,234.56');
  assert.equal(formatAmount(-500), '-$5.00');
  assert.equal(formatAmount(7), '$0.07');
  assert.throws(() => formatAmount(1.5));
});

test('parseAmount', () => {
  assert.equal(parseAmount('$1,234.56'), 123456);
  assert.equal(parseAmount('12.5'), 1250);
  assert.equal(parseAmount('-$3'), -300);
  assert.throws(() => parseAmount('twelve'));
});

test('summarize', () => {
  const text = summarize([{ label: 'Hosting', amount: 123456 }, { label: 'Domain', amount: 1200 }], 'March');
  assert.equal(text, 'March\nHosting: $1,234.56\nDomain: $12.00\nTotal: $1,246.56');
  assert.equal(summarize([]), 'Total: $0.00');
});

test('byLabel', () => {
  const sorted = byLabel([{ label: 'b', amount: 1 }, { label: 'A', amount: 2 }, { label: 'a', amount: 1 }]);
  assert.deepEqual(sorted.map((e) => e.label + e.amount), ['a1', 'A2', 'b1']);
});

if (failed) {
  console.log(`\n${failed} failing`);
  process.exit(1);
}
console.log('\nall passing');
