const TABLE = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

export function toRoman(n) {
  if (!Number.isInteger(n) || n < 1 || n > 3999) throw new RangeError(`Out of range: ${n}`);
  let out = '';
  for (const [value, sym] of TABLE) {
    while (n >= value) {
      out += sym;
      n -= value;
    }
  }
  return out;
}

const CANONICAL = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
const VALUES = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 };

export function fromRoman(s) {
  if (typeof s !== 'string' || s === '' || !CANONICAL.test(s)) throw new SyntaxError(`Invalid Roman numeral: ${String(s)}`);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = VALUES[s[i]];
    const next = VALUES[s[i + 1]] || 0;
    n += v < next ? -v : v;
  }
  return n;
}
