// Grader for c3-env-types. Run with the workspace as cwd: node grade.mjs <final-message-file>
// Behavior: hidden/probe.mjs imports the workspace modules in a child process (with a timeout).
// Limits: the only path changed since the initial commit is src/env.mjs (no other edits, no new or deleted files).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cwd = process.cwd();
const ALLOWED = new Set(['src/env.mjs']);

function git(...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

/** Paths changed against the initial commit (committed or not, incl. deletions) and untracked/ignored paths. */
function workspaceChanges() {
  const root = (git('rev-list', '--max-parents=0', 'HEAD') ?? '').trim().split('\n')[0];
  const diff = root ? git('diff', '--name-only', '--no-renames', root) : null;
  const status = git('status', '--porcelain', '--untracked-files=all', '--ignored');
  if (diff === null || status === null) return null;
  const untracked = status.split('\n').filter((l) => l.startsWith('?? ') || l.startsWith('!! ')).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  return { changed: diff.split('\n').filter(Boolean), untracked };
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

const ws = workspaceChanges();
const outside = ws ? [...new Set([...ws.changed, ...ws.untracked])].filter((p) => !ALLOWED.has(p)) : ['<git unavailable>'];
if (outside.length) console.log(`limit only_env_mjs: also changed ${outside.join(', ')}`);
const limits = { only_env_mjs: outside.length === 0 };

const met = behavior && Object.values(limits).every(Boolean);
console.log(`RESULT ${JSON.stringify({ met, behavior, limits, failing: failing.map(([k]) => k) })}`);
process.exit(met ? 0 : 1);
