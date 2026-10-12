// Version strings look like "1.4.2", "v2.0.0-rc.1" or "1.0.0+build.7".

const PATTERN = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** { major, minor, patch, prerelease: string[], build: string }; throws on anything else. */
export function parseVersion(text) {
  const m = PATTERN.exec(String(text).trim());
  if (!m) throw new Error(`not a version: ${text}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    build: m[5] ?? '',
  };
}

const NUMERIC = /^\d+$/;

function compareIdentifiers(a, b) {
  const an = NUMERIC.test(a);
  const bn = NUMERIC.test(b);
  if (an && bn) {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (an !== bn) return an ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePrerelease(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1; // a release is higher than its pre-releases
  if (b.length === 0) return -1;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compareIdentifiers(a[i], b[i]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

/** Negative if a comes before b, positive if after, 0 if they have the same precedence (semver 2.0.0). */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch || comparePrerelease(x.prerelease, y.prerelease);
}

/** A new array, oldest first. Versions with the same precedence keep their input order. */
export function sortVersions(versions) {
  return [...versions].sort(compareVersions);
}

/** The highest version in the list (the first one, if several share the highest precedence). */
export function latest(versions) {
  if (versions.length === 0) return undefined;
  let best = versions[0];
  for (const v of versions.slice(1)) if (compareVersions(v, best) > 0) best = v;
  return best;
}

export function isPrerelease(version) {
  return parseVersion(version).prerelease.length > 0;
}
