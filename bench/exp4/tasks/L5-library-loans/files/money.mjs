// Money is always an integer number of cents. Formatting happens only at the edges (receipts, reports).

export function assertCents(cents, what = 'amount') {
  if (!Number.isInteger(cents)) throw new TypeError(`${what} must be a whole number of cents: ${cents}`);
  return cents;
}

/** 350 -> '$3.50'. */
export function formatMoney(cents) {
  assertCents(cents);
  const whole = Math.trunc(cents / 100);
  const frac = String(Math.abs(cents % 100)).padStart(2, '0');
  return `$${whole}.${frac}`;
}

/** '3.50', '$3.50' or '3' -> cents. Throws on anything else. */
export function parseMoney(s) {
  const m = /^\s*\$?(\d+)(?:\.(\d{1,2}))?\s*$/.exec(String(s));
  if (!m) throw new Error(`invalid amount: ${s}`);
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

export function sumCents(values) {
  return values.reduce((total, v) => total + assertCents(v), 0);
}
