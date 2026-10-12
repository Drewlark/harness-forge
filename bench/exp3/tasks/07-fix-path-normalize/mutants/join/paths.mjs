/**
 * POSIX path helpers that work on strings only (no file system, no cwd).
 */

function resolveSegments(segments, absolute) {
  const out = [];
  for (const seg of segments) {
    if (seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!absolute) out.push('..');
      continue;
    }
    out.push(seg);
  }
  return out;
}

export function normalize(path) {
  const collapsed = path.replace(/\/+/g, '/');
  const absolute = collapsed.startsWith('/');
  const trailing = collapsed.endsWith('/');
  const body = collapsed.replace(/^\//, '').replace(/\/$/, '');
  const segments = resolveSegments(body === '' ? [] : body.split('/'), absolute);
  let result = segments.join('/');
  if (absolute) result = '/' + result;
  if (result === '') result = '.';
  if (trailing && !result.endsWith('/')) result += '/';
  return result;
}

export function join(...parts) {
  let joined = '';
  for (const part of parts) {
    if (part === '') continue;
    joined = part.startsWith('/') || joined === '' ? part : `${joined}/${part}`;
  }
  return joined === '' ? '.' : normalize(joined);
}

function splitPath(path) {
  return normalize(path).split('/').filter((s) => s !== '' && s !== '.');
}

export function relative(from, to) {
  if (from.startsWith('/') !== to.startsWith('/')) {
    throw new TypeError(`cannot relate ${JSON.stringify(from)} and ${JSON.stringify(to)}`);
  }
  const a = splitPath(from);
  const b = splitPath(to);
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common++;
  const ups = a.slice(common).map(() => '..');
  const result = [...ups, ...b.slice(common)].join('/');
  return result === '' ? '.' : result;
}
