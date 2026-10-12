// Money helpers. All amounts are integers in cents.

const AMOUNT = /^(-)?\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/** Parse "$1,234.56", "-19.99", "5", "$0.5" ... into integer cents. */
export function parse(str) {
  if (typeof str !== 'string') throw new TypeError('amount must be a string');
  const m = AMOUNT.exec(str.trim());
  if (!m) throw new Error(`invalid amount: ${str}`);
  const dollars = Number(m[2].replace(/,/g, ''));
  const cents = Number((m[3] || '0').padEnd(2, '0'));
  const value = dollars * 100 + cents;
  return m[1] && value !== 0 ? -value : value;
}

function groupThousands(digits) {
  return digits.replace(/\B(?=(\d{3})+$)/g, ',');
}

/** Format integer cents as "$1,234.56" / "-$1.05". */
export function format(cents) {
  if (!Number.isInteger(cents)) throw new TypeError('cents must be an integer');
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${groupThousands(String(dollars))}.${String(rem).padStart(2, '0')}`;
}

/**
 * Split `total` cents into parts proportional to `ratios` using the
 * largest remainder method.
 */
export function allocate(total, ratios) {
  if (!Number.isInteger(total) || total < 0) throw new RangeError('total must be a non-negative integer');
  if (!Array.isArray(ratios) || ratios.length === 0) throw new RangeError('ratios must be a non-empty array');
  if (ratios.some((r) => !Number.isInteger(r) || r < 0)) throw new RangeError('ratios must be non-negative integers');
  const sum = ratios.reduce((a, b) => a + b, 0);
  if (sum === 0) throw new RangeError('ratios must not all be zero');
  const shares = ratios.map((r) => Math.floor((total * r) / sum));
  const remainders = ratios.map((r) => (total * r) % sum); // exact integer remainders
  let left = total - shares.reduce((a, b) => a + b, 0);
  const byRemainder = ratios.map((_, i) => i).sort((a, b) => remainders[b] - remainders[a] || a - b);
  for (const i of byRemainder) {
    if (left === 0) break;
    shares[i]++;
    left--;
  }
  return shares;
}
