import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const fails = (fn, InventoryError, code, sku) =>
  assert.throws(fn, (e) => {
    assert.ok(e instanceof InventoryError, `expected an InventoryError, got ${e}`);
    assert.equal(e.code, code);
    assert.equal(e.sku, sku);
    return true;
  });

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'inventory.mjs')).href),
  behaviors: {
    core: ({ Inventory }) => {
      const inv = new Inventory({ A: 10, B: 2 });
      assert.equal(inv.available('A'), 10);
      inv.reserve('o1', { A: 3, B: 1 });
      assert.equal(inv.available('A'), 7);
      assert.equal(inv.onHand('A'), 10);
      assert.equal(inv.available('B'), 1);
      assert.equal(inv.onHand('B'), 2);
    },
    'all-or-nothing': ({ Inventory, InventoryError }) => {
      const inv = new Inventory({ A: 5, B: 1 });
      fails(() => inv.reserve('o1', { A: 2, B: 2 }), InventoryError, 'INSUFFICIENT_STOCK', 'B');
      assert.equal(inv.available('A'), 5);
      assert.equal(inv.available('B'), 1);
      inv.reserve('o1', { A: 4 });
      assert.equal(inv.available('A'), 1);
      const inv2 = new Inventory({ A: 5, B: 1 });
      fails(() => inv2.reserve('o2', { A: 3, B: -1 }), InventoryError, 'INVALID_QUANTITY', 'B');
      assert.equal(inv2.available('A'), 5);
    },
    insufficient: ({ Inventory, InventoryError }) => {
      const inv = new Inventory({ A: 10, B: 2 });
      fails(() => inv.reserve('o1', { A: 11 }), InventoryError, 'INSUFFICIENT_STOCK', 'A');
      inv.reserve('o2', { B: 2 });
      assert.equal(inv.available('B'), 0);
      inv.reserve('o3', { A: 6 });
      fails(() => inv.reserve('o4', { A: 5 }), InventoryError, 'INSUFFICIENT_STOCK', 'A');
      inv.reserve('o5', { A: 4 });
      assert.equal(inv.available('A'), 0);
    },
    'invalid-quantity': ({ Inventory, InventoryError }) => {
      const inv = new Inventory({ A: 10 });
      for (const q of [0, -1, 1.5, '2', NaN, null]) fails(() => inv.reserve('o1', { A: q }), InventoryError, 'INVALID_QUANTITY', 'A');
      for (const q of [0, -3, 2.5, '4']) fails(() => inv.restock('A', q), InventoryError, 'INVALID_QUANTITY', 'A');
      assert.equal(inv.onHand('A'), 10);
      assert.equal(inv.available('A'), 10);
    },
    'unknown-sku': ({ Inventory, InventoryError }) => {
      const inv = new Inventory({ A: 10 });
      fails(() => inv.onHand('Z'), InventoryError, 'UNKNOWN_SKU', 'Z');
      fails(() => inv.available('Z'), InventoryError, 'UNKNOWN_SKU', 'Z');
      fails(() => inv.reserve('o1', { A: 1, Z: 1 }), InventoryError, 'UNKNOWN_SKU', 'Z');
      fails(() => inv.reserve('o2', { Y: 1, A: 1 }), InventoryError, 'UNKNOWN_SKU', 'Y');
      fails(() => inv.reserve('o3', { A: 99, Z: 1 }), InventoryError, 'INSUFFICIENT_STOCK', 'A');
    },
    'release-idempotent': ({ Inventory }) => {
      const inv = new Inventory({ A: 10 });
      inv.reserve('o1', { A: 4 });
      assert.equal(inv.release('o1'), true);
      assert.equal(inv.available('A'), 10);
      assert.equal(inv.release('o1'), false);
      assert.equal(inv.available('A'), 10);
      assert.equal(inv.release('nope'), false);
      inv.reserve('o2', { A: 3 });
      inv.commit('o2');
      assert.equal(inv.release('o2'), false);
      assert.equal(inv.onHand('A'), 7);
    },
    commit: ({ Inventory, InventoryError }) => {
      const inv = new Inventory({ A: 10, B: 5 });
      inv.reserve('o1', { A: 3, B: 4 });
      inv.reserve('o2', { A: 2 });
      inv.commit('o1');
      assert.equal(inv.onHand('A'), 7);
      assert.equal(inv.available('A'), 5);
      assert.equal(inv.onHand('B'), 1);
      assert.equal(inv.available('B'), 1);
      fails(() => inv.commit('o1'), InventoryError, 'UNKNOWN_ORDER', null);
      fails(() => inv.commit('nope'), InventoryError, 'UNKNOWN_ORDER', null);
    },
    'duplicate-order': ({ Inventory, InventoryError }) => {
      const inv = new Inventory({ A: 10 });
      inv.reserve('o1', { A: 2 });
      fails(() => inv.reserve('o1', { A: 1 }), InventoryError, 'DUPLICATE_ORDER', null);
      assert.equal(inv.available('A'), 8);
      inv.commit('o1');
      assert.equal(inv.onHand('A'), 8);
      inv.reserve('o1', { A: 1 });
    },
    restock: ({ Inventory }) => {
      const inv = new Inventory({ A: 2 });
      inv.reserve('o1', { A: 1 });
      inv.restock('A', 4);
      assert.equal(inv.onHand('A'), 6);
      assert.equal(inv.available('A'), 5);
      inv.restock('N', 3);
      assert.equal(inv.onHand('N'), 3);
      assert.equal(inv.available('N'), 3);
    },
  },
});
