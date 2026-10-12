import { isPrerelease, latest, sortVersions } from './versions.mjs';

/**
 * Markdown release notes, newest release first.
 * releases: [{ version, notes: string[] }]
 */
export function changelog(releases) {
  const byVersion = new Map(releases.map((r) => [r.version, r]));
  const order = sortVersions(releases.map((r) => r.version)).reverse();
  const out = [];
  for (const version of order) {
    out.push(`## ${version}${isPrerelease(version) ? ' (pre-release)' : ''}`);
    for (const note of byVersion.get(version).notes) out.push(`- ${note}`);
    out.push('');
  }
  return out.join('\n').trimEnd() + '\n';
}

/** The newest stable (non-pre-release) version, or undefined if there is none. */
export function latestStable(versions) {
  return latest(versions.filter((v) => !isPrerelease(v)));
}
