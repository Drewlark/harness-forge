const VERSION_RE = /^(v?)(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const HEADER_RE = /^([a-z]+)(?:\([^()]*\))?(!)?: (.+)$/;
const NONE = 0;
const PATCH = 1;
const MINOR = 2;
const MAJOR = 3;

function commitBump(message) {
  const [header, ...rest] = String(message).split('\n');
  const m = HEADER_RE.exec(header);
  if (!m) return NONE;
  const [, type, bang] = m;
  if (bang || rest.some((line) => line.startsWith('BREAKING CHANGE: ') || line.startsWith('BREAKING-CHANGE: '))) return MAJOR;
  if (type === 'feat') return MINOR;
  if (type === 'fix' || type === 'perf') return PATCH;
  return PATCH;
}

function applyBump([major, minor, patch], bump) {
  if (bump === MAJOR) return [major + 1, 0, 0];
  if (bump === MINOR) return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

export function nextVersion(current, commits) {
  const m = typeof current === 'string' ? VERSION_RE.exec(current) : null;
  if (!m) throw new TypeError(`invalid version: ${JSON.stringify(current)}`);
  const prefix = m[1];
  const base = [Number(m[2]), Number(m[3]), Number(m[4])];
  const prerelease = m[5];

  let bump = NONE;
  for (const c of commits) bump = Math.max(bump, commitBump(c));
  if (bump === NONE) return null;
  if (base[0] === 0 && bump === MAJOR) bump = MINOR;

  let next;
  if (prerelease !== undefined) {
    const contained = base[1] === 0 && base[2] === 0 ? MAJOR : base[2] === 0 ? MINOR : PATCH;
    next = bump <= contained ? base : applyBump(base, bump);
  } else {
    next = applyBump(base, bump);
  }
  return prefix + next.join('.');
}
