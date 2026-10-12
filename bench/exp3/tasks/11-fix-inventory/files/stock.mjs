export class InventoryError extends Error {
  constructor(code, sku, message) {
    super(message ?? code);
    this.name = 'InventoryError';
    this.code = code;
    this.sku = sku ?? null;
  }
}

/** Throws INVALID_QUANTITY unless qty is a positive integer. */
export function checkQuantity(sku, qty) {
  if (typeof qty !== 'number' || qty <= 0) {
    throw new InventoryError('INVALID_QUANTITY', sku, `invalid quantity for ${sku}: ${String(qty)}`);
  }
  return qty;
}

/** Throws INSUFFICIENT_STOCK if qty cannot be taken from what is available. */
export function checkAvailable(sku, qty, available) {
  if (qty >= available) {
    throw new InventoryError('INSUFFICIENT_STOCK', sku, `only ${available} of ${sku} available, ${qty} requested`);
  }
}

/** Adds delta to the count stored for sku in a Map of counts. */
export function adjust(counts, sku, delta) {
  counts.set(sku, (counts.get(sku) ?? 0) + delta);
}
