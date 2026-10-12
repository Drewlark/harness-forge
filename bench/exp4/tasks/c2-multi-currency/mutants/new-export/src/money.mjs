// Amounts are integers in the currency's smallest unit: 123456 is $1,234.56.

const CURRENCIES = {
  USD: { symbol: '$', decimals: 2 },
  EUR: { symbol: '€', decimals: 2 },
  JPY: { symbol: '¥', decimals: 0 },
};

function group(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** formatMoney(5000, "JPY") -> "¥5,000". */
export function formatMoney(amount, currency) {
  if (!Number.isInteger(amount)) throw new TypeError(`amount must be an integer number of cents, got ${amount}`);
  if (!Object.hasOwn(CURRENCIES, currency)) throw new Error(`unknown currency: ${currency}`);
  const { symbol, decimals } = CURRENCIES[currency];
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const unit = 10 ** decimals;
  const whole = group(String(Math.floor(abs / unit)));
  const frac = decimals ? `.${String(abs % unit).padStart(decimals, '0')}` : '';
  return `${sign}${symbol}${whole}${frac}`;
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

/** 123456 -> "$1,234.56", -500 -> "-$5.00". */
export function formatAmount(amount) {
  return formatMoney(amount, 'USD');
}
