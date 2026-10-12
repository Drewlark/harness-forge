import { InventoryError, adjust, checkAvailable, checkQuantity } from './stock.mjs';

export { InventoryError };

export class Inventory {
  #stock = new Map();
  #reserved = new Map();
  #orders = new Map();

  constructor(initial = {}) {
    for (const [sku, qty] of Object.entries(initial)) this.#stock.set(sku, qty);
  }

  #requireSku(sku) {
    if (!this.#stock.has(sku)) throw new InventoryError('UNKNOWN_SKU', sku, `unknown SKU ${sku}`);
  }

  onHand(sku) {
    this.#requireSku(sku);
    return this.#stock.get(sku);
  }

  available(sku) {
    this.#requireSku(sku);
    return this.#stock.get(sku) - (this.#reserved.get(sku) ?? 0);
  }

  reserve(orderId, items) {
    if (this.#orders.has(orderId)) throw new InventoryError('DUPLICATE_ORDER', null, `order ${orderId} already has a reservation`);
    const lines = Object.entries(items);
    for (const [sku, qty] of lines) {
      this.#requireSku(sku);
      checkQuantity(sku, qty);
      checkAvailable(sku, qty, this.available(sku));
    }
    for (const [sku, qty] of lines) adjust(this.#reserved, sku, qty);
    this.#orders.set(orderId, lines);
  }

  release(orderId) {
    const lines = this.#orders.get(orderId);
    if (!lines) return false;
    for (const [sku, qty] of lines) adjust(this.#reserved, sku, -qty);
    this.#orders.delete(orderId);
    return true;
  }

  commit(orderId) {
    const lines = this.#orders.get(orderId);
    if (!lines) throw new InventoryError('UNKNOWN_ORDER', null, `order ${orderId} has no active reservation`);
    for (const [sku, qty] of lines) {
      adjust(this.#stock, sku, -qty);
      adjust(this.#reserved, sku, -qty);
    }
    this.#orders.delete(orderId);
  }

  restock(sku, qty) {
    this.#requireSku(sku);
    checkQuantity(sku, qty);
    adjust(this.#stock, sku, qty);
  }
}
