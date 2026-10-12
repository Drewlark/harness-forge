const UNITS = [
  ['d', 86_400_000],
  ['h', 3_600_000],
  ['m', 60_000],
  ['s', 1_000],
  ['ms', 1],
];

export function parseDuration(text) {
  if (typeof text !== 'string') throw new SyntaxError('duration must be a string');
  let s = text.trim();
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1).trimStart();
  }
  if (!s) throw new SyntaxError(`invalid duration: ${JSON.stringify(text)}`);
  const re = /(\d+(?:\.\d+)?|\.\d+)\s*(ms|d|h|m|s)?\s*/y;
  let total = 0;
  let lastRank = -1;
  let pos = 0;
  while (pos < s.length) {
    re.lastIndex = pos;
    const m = re.exec(s);
    if (!m) throw new SyntaxError(`invalid duration: ${JSON.stringify(text)}`);
    const rank = UNITS.findIndex(([u]) => u === (m[2] ?? 'ms'));
    if (rank <= lastRank) throw new SyntaxError(`units out of order in ${JSON.stringify(text)}`);
    lastRank = rank;
    total += Number(m[1]) * UNITS[rank][1];
    pos = re.lastIndex;
  }
  return sign * total;
}

export function formatDuration(ms) {
  if (ms === 0) return '0s';
  let rest = Math.abs(ms);
  let out = ms < 0 ? '-' : '';
  for (const [u, size] of UNITS) {
    const n = Math.floor(rest / size);
    if (n) out += `${n}${u}`;
    rest -= n * size;
  }
  return out;
}
