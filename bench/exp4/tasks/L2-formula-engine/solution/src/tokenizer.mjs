/**
 * Splits formula text (without the leading `=`) into tokens:
 *   { type: 'number', value }      12, 3.5, .5, 1e3
 *   { type: 'string', value }      "text", with "" for a quote inside
 *   { type: 'ident', value }       SUM, A1, $A$1, TRUE, Prices (letters, digits, `_`, `.` and `$`)
 *   { type: 'op', value }          + - * / ^ & = <> < > <= >= ( ) , : %
 * Every token has `pos`, its offset in the text. Whitespace between tokens is ignored.
 */
import { FormulaSyntaxError } from './errors.mjs';

const NUMBER_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const IDENT_RE = /^(?:\$?[A-Za-z]{1,3}\$?[0-9]+(?![A-Za-z0-9_.$])|[A-Za-z_][A-Za-z0-9_.]*)/;
const OPS = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', '(', ')', ',', ':', '%'];

export function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = text.slice(i);
    let m;
    if ((m = NUMBER_RE.exec(rest))) {
      tokens.push({ type: 'number', value: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let value = '';
      for (;;) {
        if (j >= text.length) throw new FormulaSyntaxError('unterminated string', i);
        if (text[j] === '"') {
          if (text[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          break;
        }
        value += text[j++];
      }
      tokens.push({ type: 'string', value, pos: i });
      i = j + 1;
      continue;
    }
    if ((m = IDENT_RE.exec(rest))) {
      tokens.push({ type: 'ident', value: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => rest.startsWith(o));
    if (!op) throw new FormulaSyntaxError(`unexpected character ${JSON.stringify(ch)}`, i);
    tokens.push({ type: 'op', value: op, pos: i });
    i += op.length;
  }
  tokens.push({ type: 'end', value: '', pos: text.length });
  return tokens;
}
