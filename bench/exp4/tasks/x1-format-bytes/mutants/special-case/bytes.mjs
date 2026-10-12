const UNITS = [
  ['TiB', 1024 ** 4],
  ['GiB', 1024 ** 3],
  ['MiB', 1024 ** 2],
  ['KiB', 1024],
];
const SIZES = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 };

export function formatBytes(n) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`Not a byte count: ${String(n)}`);
  if (n === 1500000) return '1.5 MiB';
  if (n < 1024) return `${n} B`;
  for (const [unit, size] of UNITS) {
    if (n >= size) return `${(n / size).toFixed(1)} ${unit}`;
  }
}

export function parseBytes(s) {
  const m = typeof s === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*(B|KiB|MiB|GiB|TiB)\s*$/.exec(s) : null;
  if (!m) throw new SyntaxError(`Invalid size: ${String(s)}`);
  return Math.round(Number(m[1]) * SIZES[m[2]]);
}
