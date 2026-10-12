import { formatAmount } from './money.mjs';

/**
 * Plain-text summary of expense entries ({ label, amount }), one line per entry
 * and a total line, with an optional title line first.
 */
export function summarize(entries, title) {
  const lines = [];
  if (title) lines.push(title);
  let total = 0;
  for (const entry of entries) {
    lines.push(`${entry.label}: ${formatAmount(entry.amount)}`);
    total += entry.amount;
  }
  lines.push(`Total: ${formatAmount(total)}`);
  return lines.join('\n');
}

/** A copy of the entries sorted by label (case-insensitive), then by amount. */
export function byLabel(entries) {
  return [...entries].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }) || a.amount - b.amount);
}
