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
  return items.filter((item) => item.reorder > 0 && item.qty <= item.reorder);
}

/** The plain-text stock report, optionally for one category only. */
export function renderReport(items, { category } = {}) {
  const shown = category === undefined ? items : items.filter((item) => item.category === category);
  const lines = ['INVENTORY REPORT'];
  const totals = Object.entries(totalsByCategory(shown)).sort(([a, ta], [b, tb]) => tb.value - ta.value || (a < b ? -1 : a > b ? 1 : 0));
  const all = { skus: 0, units: 0, value: 0 };
  for (const [name, t] of totals) {
    lines.push(`${name}: ${t.skus} skus, ${t.units} units, ${formatCents(t.value)}`);
    all.skus += t.skus;
    all.units += t.units;
    all.value += t.value;
  }
  lines.push(`TOTAL: ${all.skus} skus, ${all.units} units, ${formatCents(all.value)}`);
  lines.push('LOW STOCK');
  const low = lowStock(items);
  for (const item of low) {
    lines.push(`- ${item.sku} ${item.name} (qty ${item.qty}, reorder ${item.reorder})`);
  }
  if (low.length === 0) lines.push('- none');
  return lines.join('\n');
}
