import { formatMoney, roundCents, sumCents } from './money.mjs';

/**
 * An invoice line is { description, price, qty }. Its total is price * qty,
 * rounded to cents.
 */
export function lineTotal(line) {
  if (!Number.isInteger(line.qty) || line.qty < 1) throw new Error(`bad quantity for ${line.description}`);
  if (typeof line.price !== 'number' || !(line.price >= 0)) throw new Error(`bad price for ${line.description}`);
  return roundCents(line.price * line.qty);
}

/**
 * Totals for a list of lines: subtotal is the sum of the rounded line totals,
 * tax is subtotal * taxRate rounded to cents, total is subtotal + tax.
 */
export function totals(lines, taxRate = 0) {
  const subtotal = sumCents(lines.map(lineTotal));
  const tax = roundCents(subtotal * taxRate);
  return { subtotal, tax, total: roundCents(subtotal + tax) };
}

/** Plain-text rendering of an invoice. */
export function render(lines, taxRate = 0) {
  const out = [];
  for (const line of lines) {
    out.push(`${line.description} x${line.qty}  ${formatMoney(lineTotal(line))}`);
  }
  const t = totals(lines, taxRate);
  out.push(`Subtotal  ${formatMoney(t.subtotal)}`);
  out.push(`Tax  ${formatMoney(t.tax)}`);
  out.push(`Total  ${formatMoney(t.total)}`);
  return out.join('\n');
}
