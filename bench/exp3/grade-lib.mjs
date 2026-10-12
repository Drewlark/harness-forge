/**
 * Shared hidden grader for experiment 3 tasks.
 *
 * A task's hidden/grade.mjs calls `grade(import.meta.url, { load, behaviors })`. Run with the
 * workspace as the working directory, it checks every behavior in its own Node process (so a
 * crash, hang or `process.exit` in the workspace code only fails that behavior), then prints one
 * line `RESULT {"<behavior id>": true|false, ...}` and exits 0 only if every behavior passed.
 *
 * Each behavior check receives the loaded module(s) and throws (usually via node:assert) to fail.
 * The child prints a random token on success. The token arrives in argv and is removed from argv
 * before any workspace code is imported, so the code under test cannot print it.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

const PER_BEHAVIOR_TIMEOUT_MS = 5_000;

/**
 * @param {string} selfUrl import.meta.url of the task's grade.mjs
 * @param {{ load: (cwd: string) => Promise<unknown>, behaviors: Record<string, (mod: any) => unknown | Promise<unknown>> }} spec
 */
export async function grade(selfUrl, spec) {
  const self = fileURLToPath(selfUrl);
  const ids = Object.keys(spec.behaviors);

  if (process.argv[2] === '--one') {
    const [, , , id, token] = process.argv;
    process.argv.splice(2);
    // Captured before the workspace code runs, so it cannot replace them.
    const realLog = console.log.bind(console);
    const realExit = process.exit.bind(process);
    try {
      const mod = await spec.load(process.cwd());
      await spec.behaviors[id](mod);
    } catch (err) {
      realLog(`FAIL ${id}: ${err instanceof Error ? err.message.split('\n')[0] : inspect(err)}`);
      realExit(1);
    }
    realLog(`OK ${token}`);
    realExit(0);
  }

  const only = process.argv[2] === '--only' ? process.argv[3]?.split(',') : undefined;
  const result = {};
  const notes = [];
  for (const id of ids) {
    if (only && !only.includes(id)) continue;
    const token = randomUUID();
    const r = spawnSync(process.execPath, [self, '--one', id, token], { cwd: process.cwd(), encoding: 'utf8', timeout: PER_BEHAVIOR_TIMEOUT_MS });
    const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
    result[id] = pass;
    if (!pass) notes.push(r.error ? `FAIL ${id}: timed out` : ((r.stdout ?? '').split('\n').find((l) => l.startsWith(`FAIL ${id}:`)) ?? `FAIL ${id}: exit ${r.status} ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`));
  }
  for (const n of notes) console.log(n);
  console.log(`RESULT ${JSON.stringify(result)}`);
  process.exit(Object.values(result).every(Boolean) ? 0 : 1);
}
