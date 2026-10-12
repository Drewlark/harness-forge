import assert from 'node:assert/strict';
import { Inventory, InventoryError } from './inventory.mjs';

const fails = (fn, code, sku) =>
  assert.throws(fn, (e) => e instanceof InventoryError && e.code === code && e.sku === sku);

const inv = new Inventory({ A: 10, B: 2 });
inv.reserve('o1', { A: 3, B: 1 });
assert.equal(inv.available('A'), 7);
assert.equal(inv.onHand('A'), 10);

fails(() => inv.reserve('o2', { A: 8 }), 'INSUFFICIENT_STOCK', 'A');
inv.reserve('o3', { B: 1 });
assert.equal(inv.available('B'), 0);

fails(() => inv.reserve('o4', { A: 0 }), 'INVALID_QUANTITY', 'A');
fails(() => inv.reserve('o5', { A: 1.5 }), 'INVALID_QUANTITY', 'A');
fails(() => inv.restock('A', -2), 'INVALID_QUANTITY', 'A');

assert.equal(inv.release('o1'), true);
assert.equal(inv.available('A'), 10);
assert.equal(inv.release('o1'), false);
assert.equal(inv.available('A'), 10);

fails(() => inv.reserve('o3', { A: 1 }), 'DUPLICATE_ORDER', null);

console.log('ok');
