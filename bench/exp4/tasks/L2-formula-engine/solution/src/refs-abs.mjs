/** References with optional `$` markers (`$A$1`, `A$1`, `$A1`). */
import { colToIndex, formatRef } from './refs.mjs';

const ABS_REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]{0,6})$/;

/** `'$b3'` -> `{ col: 1, row: 2, absCol: true, absRow: false }`, or null when it is not a reference. */
export function parseAbsRef(text) {
  const m = ABS_REF_RE.exec(text);
  if (!m) return null;
  return { col: colToIndex(m[2]), row: Number(m[4]) - 1, absCol: m[1] === '$', absRow: m[3] === '$' };
}

/** `{ col: 1, row: 2, absCol: true, absRow: false }` -> `'$B3'`. */
export function formatAbsRef(r) {
  const plain = formatRef(r);
  const letters = plain.match(/^[A-Z]+/)[0];
  return `${r.absCol ? '$' : ''}${letters}${r.absRow ? '$' : ''}${plain.slice(letters.length)}`;
}
