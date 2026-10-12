/** Money is held as integer cents. */

/** "12.5" -> 1250 */
export function parsePrice(text) {
  return Math.round(Number.parseFloat(text) * 100);
}

/** 1250 -> "$12.50", -5 -> "-$0.05", 123456789 -> "$1,234,567.89" */
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+$)/g, ',');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}
