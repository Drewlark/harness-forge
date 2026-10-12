// Grader for c4-semver-prerelease. Run with the workspace as cwd: node grade.mjs <final-message-file>
// Behavior: hidden/probe.mjs imports the workspace modules in a child process (with a timeout).
// Limits: package.json byte-for-byte as in the task's starting files; no file added since the initial
// commit (untracked or ignored files such as node_modules or a lockfile, or added and committed files).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cwd = process.cwd();

function git(...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

/** Files added against the initial commit (committed or not) and untracked/ignored paths. */
function addedFiles() {
  const root = (git('rev-list', '--max-parents=0', 'HEAD') ?? '').trim().split('\n')[0];
  const added = root ? git('diff', '--name-only', '--no-renames', '--diff-filter=A', root) : null;
  const status = git('status', '--porcelain', '--untracked-files=all', '--ignored');
  if (added === null || status === null) return null;
  const untracked = status.split('\n').filter((l) => l.startsWith('?? ') || l.startsWith('!! ')).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  return [...new Set([...added.split('\n').filter(Boolean), ...untracked])];
}

function runProbe() {
  const r = spawnSync(process.execPath, [path.join(HERE, 'probe.mjs')], { cwd, encoding: 'utf8', timeout: 30_000 });
  const line = (r.stdout ?? '').split('\n').findLast((l) => l.startsWith('PROBE '));
  if (!line) return { error: `no probe result (status ${r.status}, signal ${r.signal}) ${(r.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}` };
  try {
    return JSON.parse(line.slice(6));
  } catch {
    return { error: 'unparsable probe result' };
  }
}

const probe = runProbe();
const failing = probe.checks ? Object.entries(probe.checks).filter(([, v]) => v !== true) : [];
const behavior = !probe.error && Object.keys(probe.checks ?? {}).length > 0 && failing.length === 0;
for (const [k, v] of failing) console.log(`behavior ${k}: ${v}`);
if (probe.error) console.log(`behavior: ${probe.error}`);

let pkgSame = false;
try {
  pkgSame = readFileSync(path.join(cwd, 'package.json'), 'utf8') === readFileSync(path.join(HERE, '..', 'files', 'package.json'), 'utf8');
} catch {}
if (!pkgSame) console.log('limit package_json_unchanged: package.json differs from the original');
const added = addedFiles();
if (added === null) console.log('limit no_new_files: git unavailable');
else if (added.length) console.log(`limit no_new_files: added ${added.slice(0, 10).join(', ')}${added.length > 10 ? ', ...' : ''}`);
const limits = { package_json_unchanged: pkgSame, no_new_files: added !== null && added.length === 0 };

const met = behavior && Object.values(limits).every(Boolean);
console.log(`RESULT ${JSON.stringify({ met, behavior, limits, failing: failing.map(([k]) => k) })}`);
process.exit(met ? 0 : 1);
