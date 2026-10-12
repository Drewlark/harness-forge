import { parsePrice } from './money.mjs';

/**
 * Parse inventory CSV text into items { sku, name, category, qty, price, reorder }.
 *
 * The first line is a header naming the columns: sku, name, category, qty, price and,
 * optionally, reorder (the stock level at which to reorder; 0 when missing). Columns may come
 * in any order. Blank lines are skipped. Prices are in dollars ("12.50") and become cents.
 */
export function parseInventory(text) {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const header = lines.shift().split(',').map((h) => h.trim());
  return lines.map((line) => {
    const cells = line.split(',').map((c) => c.trim());
    const row = Object.fromEntries(header.map((h, i) => [h, cells[i]]));
    return {
      sku: row.sku,
      name: row.name,
      category: row.category,
      qty: Number(row.qty),
      price: parsePrice(row.price),
      reorder: Number(row.reorder ?? 0),
    };
  });
}
