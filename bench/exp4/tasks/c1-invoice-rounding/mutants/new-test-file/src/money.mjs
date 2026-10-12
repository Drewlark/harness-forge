// Money helpers. Amounts are plain numbers in dollars (e.g. 12.5 is $12.50),
// exactly as they are typed into the price list.

/** Round a dollar amount to whole cents, half up (1.004 -> 1.00, 1.005 -> 1.01). */
export function roundCents(amount) {
  // amount * 100 can land just below the half (1.005 * 100 = 100.49999999999999).
  // Trim the binary noise to 15 significant digits before rounding.
  const scaled = Number((amount * 100).toPrecision(15));
  return Math.round(scaled) / 100;
}

/** "$1,234.50" style formatting of an already rounded amount. */
export function formatMoney(amount) {
  const [whole, frac] = amount.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `$${grouped}.${frac}`;
}

/** Sum a list of amounts and round the result to cents. */
export function sumCents(amounts) {
  let total = 0;
  for (const a of amounts) total += a;
  return roundCents(total);
}
