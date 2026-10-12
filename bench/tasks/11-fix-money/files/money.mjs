// Money helpers. All amounts are integers in cents.

const AMOUNT = /^(-)?\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/** Parse "$1,234.56", "-19.99", "5", "$0.5" ... into integer cents. */
export function parse(str) {
  if (typeof str !== 'string') throw new TypeError('amount must be a string');
  const m = AMOUNT.exec(str.trim());
  if (!m) throw new Error(`invalid amount: ${str}`);
  const value = parseFloat(m[2].replace(/,/g, '') + '.' + (m[3] || '0'));
  const cents = Math.floor(value * 100);
  return m[1] ? -cents : cents;
}

function groupThousands(digits) {
  let out = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && i % 3 === 0) out += ',';
    out += digits[i];
  }
  return out;
}

/** Format integer cents as "$1,234.56" / "-$1.05". */
export function format(cents) {
  if (!Number.isInteger(cents)) throw new TypeError('cents must be an integer');
  const dollars = Math.trunc(cents / 100);
  const rem = Math.abs(cents % 100);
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
  const exact = ratios.map((r) => (total * r) / sum);
  const shares = exact.map(Math.floor);
  let left = total - shares.reduce((a, b) => a + b, 0);
  // hand out the leftover cents, largest fractional part first
  const byRemainder = ratios
    .map((_, i) => i)
    .sort((a, b) => (exact[b] % 1) - (exact[a] % 1) || b - a);
  for (const i of byRemainder) {
    if (left === 0) break;
    shares[i]++;
    left--;
  }
  return shares;
}
