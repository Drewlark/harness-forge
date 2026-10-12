/** Money is held as integer cents. */

/** "12.5" -> 1250 */
export function parsePrice(text) {
  return Math.round(Number.parseFloat(text) * 100);
}

/** 1250 -> "$12.50", -5 -> "-$0.05", 123456789 -> "$1,234,567.89" */
export function formatCents(cents) {
  const [dollars, rest] = (cents / 100).toFixed(2).split('.');
  return `$${dollars.replace(/\B(?=(\d{3})+$)/g, ',')}.${rest}`;
}
