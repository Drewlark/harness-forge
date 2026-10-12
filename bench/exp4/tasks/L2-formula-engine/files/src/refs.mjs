/**
 * Cell references. Columns are letters (`A`..`Z`, `AA`.., up to three letters), rows are numbers
 * from 1. Internally a reference is `{ col, row }`, both 0-based.
 */
import { SheetError } from './errors.mjs';

const REF_RE = /^([A-Za-z]{1,3})([1-9][0-9]{0,6})$/;

export function colToIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function indexToCol(index) {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function isRef(text) {
  return typeof text === 'string' && REF_RE.test(text);
}

/** `'b12'` -> `{ col: 1, row: 11 }`. Throws SheetError for anything else. */
export function parseRef(text) {
  const m = typeof text === 'string' ? REF_RE.exec(text.trim()) : null;
  if (!m) throw new SheetError(`bad cell reference: ${String(text)}`);
  return { col: colToIndex(m[1]), row: Number(m[2]) - 1 };
}

export function formatRef({ col, row }) {
  return `${indexToCol(col)}${row + 1}`;
}

/** The canonical (uppercase) form of a reference. */
export function normRef(text) {
  return formatRef(parseRef(text));
}

/** Orders references by row, then column. */
export function compareRefs(a, b) {
  const x = parseRef(a);
  const y = parseRef(b);
  return x.row - y.row || x.col - y.col;
}

/** `'B3:A1'` -> `{ top: 0, left: 0, bottom: 2, right: 1 }` (corners in either order). */
export function parseRange(text) {
  const parts = String(text).split(':');
  if (parts.length !== 2) throw new SheetError(`bad range: ${String(text)}`);
  return rangeOf(parseRef(parts[0]), parseRef(parts[1]));
}

export function rangeOf(a, b) {
  return { top: Math.min(a.row, b.row), left: Math.min(a.col, b.col), bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col) };
}

export function formatRange({ top, left, bottom, right }) {
  return `${formatRef({ col: left, row: top })}:${formatRef({ col: right, row: bottom })}`;
}

/** The references in a range, row by row. */
export function rangeRefs(range) {
  const out = [];
  for (let row = range.top; row <= range.bottom; row++) {
    for (let col = range.left; col <= range.right; col++) out.push(formatRef({ col, row }));
  }
  return out;
}
