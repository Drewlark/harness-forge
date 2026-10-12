// Amounts are integers in cents: 123456 is $1,234.56.

function group(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 123456 -> "$1,234.56", -500 -> "-$5.00". */
export function formatAmount(amount) {
  if (!Number.isInteger(amount)) throw new TypeError(`amount must be an integer number of cents, got ${amount}`);
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const whole = group(String(Math.floor(abs / 100)));
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}$${whole}.${cents}`;
}

/** "$1,234.56" -> 123456. The "$" and the thousands separators are optional. */
export function parseAmount(text) {
  const m = /^(-)?\$?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?$/.exec(String(text).trim());
  if (!m) throw new Error(`not an amount: ${text}`);
  const whole = Number(m[2].replace(/,/g, ''));
  const cents = Number((m[3] ?? '0').padEnd(2, '0'));
  const value = whole * 100 + cents;
  return m[1] ? -value : value;
}
