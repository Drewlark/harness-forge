import { formatCents } from './money.mjs';

/** Per-category totals in order of first appearance: { [category]: { skus, units, value } }. */
export function totalsByCategory(items) {
  const totals = {};
  for (const item of items) {
    const t = (totals[item.category] ??= { skus: 0, units: 0, value: 0 });
    t.skus += 1;
    t.units += item.qty;
    t.value += item.qty * item.price;
  }
  return totals;
}

/** Items that need reordering. */
export function lowStock(items) {
  return items.filter((item) => item.qty < item.reorder);
}

/** The plain-text stock report. */
export function renderReport(items) {
  const lines = ['INVENTORY REPORT'];
  for (const [category, t] of Object.entries(totalsByCategory(items))) {
    lines.push(`${category}: ${t.skus} skus, ${t.units} units, ${formatCents(t.value)}`);
  }
  lines.push('LOW STOCK');
  for (const item of lowStock(items)) {
    lines.push(`- ${item.sku} ${item.name} (qty ${item.qty}, reorder ${item.reorder})`);
  }
  return lines.join('\n');
}
