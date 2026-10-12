/** Money is held as integer cents. */

/** "12.5" -> 1250 */
export function parsePrice(text) {
  return Math.round(Number.parseFloat(text) * 100);
}

/** 1250 -> "$12.50", -5 -> "-$0.05" */
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
