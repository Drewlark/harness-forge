import { parsePrice } from './money.mjs';

/**
 * Parse inventory CSV text into items { sku, name, category, qty, price, reorder }.
 *
 * The first line is a header naming the columns: sku, name, category, qty, price and,
 * optionally, reorder (the stock level at which to reorder; 0 when missing). Columns may come
 * in any order. Blank lines are skipped. Prices are in dollars ("12.50") and become cents.
 */
export function parseInventory(text) {
  const lines = text
    .split('\n')
    .map((line, i) => ({ line, no: i + 1 }))
    .filter(({ line }) => line.trim() !== '');
  const header = lines.shift().line.split(',').map((h) => h.trim());
  const seen = new Set();
  return lines.map(({ line, no }) => {
    const cells = line.split(',').map((c) => c.trim());
    const row = Object.fromEntries(header.map((h, i) => [h, cells[i]]));
    const fail = (what) => {
      throw new Error(`line ${no}: ${what}`);
    };
    if (!/^\d+$/.test(row.qty ?? '')) fail(`bad qty: ${row.qty}`);
    if (!/^\d+(\.\d{1,2})?$/.test(row.price ?? '')) fail(`bad price: ${row.price}`);
    if (row.reorder !== undefined && row.reorder !== '' && !/^\d+$/.test(row.reorder)) fail(`bad reorder: ${row.reorder}`);
    if (seen.has(row.sku)) fail(`duplicate sku: ${row.sku}`);
    seen.add(row.sku);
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
