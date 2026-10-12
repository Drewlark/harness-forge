const isDigit = (c) => c >= '0' && c <= '9';
const escapeChar = (c) => (isDigit(c) || c === '\\' ? '\\' + c : c);

export function encode(text) {
  const chars = Array.from(text);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    let n = 1;
    while (i + n < chars.length && chars[i + n] === c) n++;
    const e = escapeChar(c);
    if (n >= 3) out += String(n) + e;
    else out += e.repeat(n);
    i += n;
  }
  return out;
}

export function decode(code) {
  const chars = Array.from(code);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    let digits = '';
    while (i < chars.length && isDigit(chars[i])) digits += chars[i++];
    if (digits !== '' && digits[0] === '0') throw new SyntaxError(`bad count ${digits} in ${JSON.stringify(code)}`);
    if (i >= chars.length) throw new SyntaxError(`count without a character in ${JSON.stringify(code)}`);
    let c = chars[i++];
    if (c === '\\') {
      if (i >= chars.length) throw new SyntaxError(`dangling escape in ${JSON.stringify(code)}`);
      c = chars[i++];
      if (!isDigit(c) && c !== '\\') throw new SyntaxError(`invalid escape \\${c} in ${JSON.stringify(code)}`);
      out += c;
      continue;
    }
    out += c.repeat(digits === '' ? 1 : Number(digits));
  }
  return out;
}
