/**
 * Renders part of a sheet as a plain-text grid:
 *
 *        A     B
 *   1    2  Total
 *   2  3.5     20
 *
 * The header row holds the column letters; each later row starts with its row number. Cells show
 * `sheet.display(ref)`. Numbers are right-aligned, everything else left-aligned (column letters are
 * right-aligned); columns are as wide as their widest entry and separated by two spaces; the
 * row-number column is as wide as the largest row number. Trailing spaces are removed.
 */
import { formatRef, indexToCol, parseRange } from './refs.mjs';

export function renderGrid(sheet, rangeText) {
  const range = rangeText ? parseRange(rangeText) : sheet.usedRange() ? parseRange(sheet.usedRange()) : null;
  if (!range) return '';
  const cols = [];
  for (let c = range.left; c <= range.right; c++) cols.push(c);
  const rows = [];
  for (let r = range.top; r <= range.bottom; r++) rows.push(r);
  const cells = rows.map((row) =>
    cols.map((col) => {
      const ref = formatRef({ col, row });
      return { text: sheet.display(ref), right: typeof sheet.get(ref) === 'number' };
    }),
  );
  const widths = cols.map((col, i) => Math.max(indexToCol(col).length, ...cells.map((r) => r[i].text.length)));
  const labelWidth = String(range.bottom + 1).length;
  const pad = (text, width, right) => (right ? text.padStart(width) : text.padEnd(width));
  const lines = [[' '.repeat(labelWidth), ...cols.map((col, i) => pad(indexToCol(col), widths[i], true))].join('  ')];
  rows.forEach((row, r) => {
    lines.push([pad(String(row + 1), labelWidth, true), ...cells[r].map((cell, i) => pad(cell.text, widths[i], cell.right))].join('  '));
  });
  return lines.map((l) => l.trimEnd()).join('\n');
}
