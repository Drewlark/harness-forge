const NUM = '(0|[1-9]\\d*)';
const ID = '[0-9A-Za-z-]+';
const VERSION_RE = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-(${ID}(?:\\.${ID})*))?$`);

function parse(v) {
  if (typeof v !== 'string') throw new TypeError('version must be a string');
  const m = VERSION_RE.exec(v);
  if (!m) throw new TypeError(`Invalid version: ${JSON.stringify(v)}`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

const sign = (x) => (x < 0 ? -1 : x > 0 ? 1 : 0);

function compareIds(a, b) {
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  if (an && bn) return sign(Number(a) - Number(b));
  if (an) return -1;
  if (bn) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareParsed(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  const n = Math.min(a.pre.length, b.pre.length);
  for (let i = 0; i < n; i++) {
    const c = compareIds(a.pre[i], b.pre[i]);
    if (c) return c;
  }
  return sign(a.pre.length - b.pre.length);
}

export function compare(a, b) {
  return compareParsed(parse(a), parse(b));
}

const v = (major, minor, patch) => ({ major, minor, patch, pre: [] });

function parseComparator(token) {
  const m = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(token);
  const op = m[1] || '=';
  const ver = parse(m[2]);
  if (op === '~') return [['>=', ver], ['<', v(ver.major, ver.minor + 1, 0)]];
  if (op === '^') {
    let upper;
    if (ver.major > 0) upper = v(ver.major + 1, 0, 0);
    else if (ver.minor > 0) upper = v(0, ver.minor + 1, 0);
    else upper = v(0, 0, ver.patch + 1);
    return [['>=', ver], ['<', upper]];
  }
  return [[op, ver]];
}

function parseRange(range) {
  if (typeof range !== 'string') throw new TypeError('range must be a string');
  return range.split('||').map((set) => {
    const tokens = set.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) throw new TypeError(`Invalid range: ${JSON.stringify(range)}`);
    return tokens.flatMap(parseComparator);
  });
}

function test(op, c) {
  switch (op) {
    case '>=': return c >= 0;
    case '<=': return c <= 0;
    case '>': return c > 0;
    case '<': return c < 0;
    default: return c === 0;
  }
}

export function satisfies(version, range) {
  const ver = parse(version);
  const sets = parseRange(range);
  return sets.some(
    (set) =>
      set.every(([op, c]) => test(op, compareParsed(ver, c))) &&
      (ver.pre.length === 0 ||
        set.some(([, c]) => c.pre.length > 0 && c.major === ver.major && c.minor === ver.minor && c.patch === ver.patch)),
  );
}
