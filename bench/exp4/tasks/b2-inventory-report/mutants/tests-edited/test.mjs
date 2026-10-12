import assert from 'node:assert/strict';
import { formatCents, parsePrice } from './money.mjs';
import { parseInventory } from './inventory.mjs';
import { lowStock, renderReport, totalsByCategory } from './report.mjs';

const CSV = [
  'sku,name,category,qty,price,reorder',
  'H1,Hammer,Tools,4,12.50,2',
  'S1,Spade,Garden,1,20,3',
  '',
  'W1,Wrench,Tools,10,7.25,5',
].join('\n');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('money', () => {
  assert.equal(parsePrice('12.5'), 1250);
  assert.equal(parsePrice('7.25'), 725);
  assert.equal(formatCents(1250), '$12.50');
  assert.equal(formatCents(5), '$0.05');
  assert.equal(formatCents(-725), '$-7.25');
});

test('parseInventory reads rows and skips blank lines', () => {
  const items = parseInventory(CSV);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], { sku: 'H1', name: 'Hammer', category: 'Tools', qty: 4, price: 1250, reorder: 2 });
  assert.equal(items[2].sku, 'W1');
});

test('columns in any order; reorder optional', () => {
  const items = parseInventory('qty,sku,price,name,category\n3,P1,1.99,Pliers,Tools');
  assert.deepEqual(items, [{ sku: 'P1', name: 'Pliers', category: 'Tools', qty: 3, price: 199, reorder: 0 }]);
});

test('totalsByCategory', () => {
  assert.deepEqual(totalsByCategory(parseInventory(CSV)), {
    Tools: { skus: 2, units: 14, value: 4 * 1250 + 10 * 725 },
    Garden: { skus: 1, units: 1, value: 2000 },
  });
});

test('lowStock', () => {
  assert.deepEqual(lowStock(parseInventory(CSV)).map((i) => i.sku), ['S1']);
});

test('renderReport', () => {
  const lines = renderReport(parseInventory(CSV)).split('\n');
  assert.equal(lines[0], 'INVENTORY REPORT');
  assert.ok(lines.includes('Tools: 2 skus, 14 units, $122.50'));
  assert.ok(lines.includes('Garden: 1 skus, 1 units, $20.00'));
  assert.ok(lines.includes('LOW STOCK'));
  assert.ok(lines.includes('- S1 Spade (qty 1, reorder 3)'));
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok   ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + ': ' + err.message);
  }
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
