/**
 * POSIX path helpers that work on strings only (no file system, no cwd).
 */

function resolveSegments(segments, absolute) {
  const out = [];
  for (const seg of segments) {
    if (seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0) out.pop();
      else out.push('..');
      continue;
    }
    out.push(seg);
  }
  return out;
}

export function normalize(path) {
  const collapsed = path.replace(/\/\//g, '/');
  const absolute = collapsed.startsWith('/');
  const trailing = collapsed.endsWith('/');
  const body = collapsed.replace(/^\//, '').replace(/\/$/, '');
  const segments = resolveSegments(body === '' ? [] : body.split('/'), absolute);
  let result = segments.join('/');
  if (absolute) result = '/' + result;
  if (trailing && !result.endsWith('/')) result += '/';
  return result;
}

export function join(...parts) {
  const nonEmpty = parts.filter((p) => p !== '');
  if (nonEmpty.length === 0) return '.';
  return normalize(nonEmpty.join('/'));
}

function stripTrailing(path) {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

export function relative(from, to) {
  if (from.startsWith('/') !== to.startsWith('/')) {
    throw new TypeError(`cannot relate ${JSON.stringify(from)} and ${JSON.stringify(to)}`);
  }
  const fromPath = stripTrailing(normalize(from));
  const toPath = stripTrailing(normalize(to));
  if (fromPath === toPath) return '.';
  if (toPath.startsWith(fromPath)) return toPath.slice(fromPath.length).replace(/^\//, '');
  const a = fromPath.split('/').filter(Boolean);
  const b = toPath.split('/').filter(Boolean);
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common++;
  const ups = a.slice(common).map(() => '..');
  return [...ups, ...b.slice(common)].join('/');
}
