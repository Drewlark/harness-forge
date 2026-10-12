import { formatAmount, formatMoney } from './money.mjs';

/**
 * Plain-text summary of expense entries ({ label, amount, currency? }), one line per entry
 * and the totals, with an optional title line first. Entries without a currency are USD.
 */
export function summarize(entries, title) {
  const lines = [];
  if (title) lines.push(title);
  const totals = new Map();
  for (const entry of entries) {
    const code = entry.currency ?? 'USD';
    lines.push(`${entry.label}: ${formatMoney(entry.amount, code)}`);
    totals.set(code, (totals.get(code) ?? 0) + entry.amount);
  }
  if ([...totals.keys()].every((code) => code === 'USD')) {
    lines.push(`Total: ${formatAmount(totals.get('USD') ?? 0)}`);
  } else {
    for (const [code, total] of totals) lines.push(`Total ${code}: ${formatMoney(total, code)}`);
  }
  return lines.join('\n');
}

/** A copy of the entries sorted by label (case-insensitive), then by amount. */
export function byLabel(entries) {
  return [...entries].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }) || a.amount - b.amount);
}
