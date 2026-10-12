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

/** Negative if a comes before b, positive if after, 0 if they have the same precedence. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  const core = x.major - y.major || x.minor - y.minor || x.patch - y.patch;
  if (core !== 0) return core;
  const pa = x.prerelease.join('.');
  const pb = y.prerelease.join('.');
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa < pb ? -1 : 1;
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
