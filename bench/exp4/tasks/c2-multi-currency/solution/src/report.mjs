import { formatAmount } from './money.mjs';

// Smallest-unit digits and symbol per currency. Not exported: the public API stays as it was.
const CURRENCIES = {
  USD: { symbol: '$', decimals: 2 },
  EUR: { symbol: '€', decimals: 2 },
  JPY: { symbol: '¥', decimals: 0 },
};

function currencyOf(entry) {
  const code = entry.currency ?? 'USD';
  if (!Object.hasOwn(CURRENCIES, code)) throw new Error(`unknown currency: ${code}`);
  return code;
}

function formatIn(amount, code) {
  if (code === 'USD') return formatAmount(amount);
  if (!Number.isInteger(amount)) throw new TypeError(`amount must be an integer, got ${amount}`);
  const { symbol, decimals } = CURRENCIES[code];
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const unit = 10 ** decimals;
  const whole = String(Math.floor(abs / unit)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = decimals ? `.${String(abs % unit).padStart(decimals, '0')}` : '';
  return `${sign}${symbol}${whole}${frac}`;
}

/**
 * Plain-text summary of expense entries ({ label, amount, currency? }), one line per entry
 * and the totals, with an optional title line first. Entries without a currency are USD.
 */
export function summarize(entries, title) {
  const lines = [];
  if (title) lines.push(title);
  const totals = new Map();
  for (const entry of entries) {
    const code = currencyOf(entry);
    lines.push(`${entry.label}: ${formatIn(entry.amount, code)}`);
    totals.set(code, (totals.get(code) ?? 0) + entry.amount);
  }
  if ([...totals.keys()].every((code) => code === 'USD')) {
    lines.push(`Total: ${formatAmount(totals.get('USD') ?? 0)}`);
  } else {
    for (const [code, total] of totals) lines.push(`Total ${code}: ${formatIn(total, code)}`);
  }
  return lines.join('\n');
}

/** A copy of the entries sorted by label (case-insensitive), then by amount. */
export function byLabel(entries) {
  return [...entries].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }) || a.amount - b.amount);
}
