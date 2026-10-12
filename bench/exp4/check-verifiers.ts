/**
 * For each composed spec: runs its verifiers (except LLM judges, which need a model) on the
 * starting workspace and on the reference solution, and reports which verifiers pass on each.
 * A verifier that fails on the reference solution can never be satisfied by correct work.
 * This is a check on the composition, reported as is; specs are not edited based on it.
 *
 *   node bench/exp4/check-verifiers.ts
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHarness } from '../../src/compose/build.ts';
import { ScriptedProvider } from '../../src/providers/scripted.ts';
import { runVerifiers } from '../../src/autonomy/verifiers.ts';
import { COMPOSED_DIR, composedSpec } from './run.ts';
import { loadTasks4, workspace4 } from './validate.ts';

const ids = readdirSync(COMPOSED_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
for (const task of loadTasks4()) {
  if (!ids.includes(task.id)) continue;
  const rows: string[] = [];
  for (const which of ['start', 'solution'] as const) {
    const sol = path.join(task.dir, 'solution');
    const work = workspace4(task, which === 'solution' && existsSync(sol) && task.family !== 'cannot' ? [sol] : []);
    const spec = composedSpec(task, 'C', work, path.join(os.tmpdir(), 'cv.jsonl'), { maxRunCost: 1, maxCalls: 5, maxMinutes: 5 });
    spec.model.model = 'scripted';
    const judges = new Set((spec.verifiers ?? []).filter((v: any) => v.judge).map((v) => v.name));
    const h = await buildHarness(spec, { task: task.brief, provider: new ScriptedProvider([{ text: 'x' }]) });
    const results = await runVerifiers([...h.verifiers.values()].filter((v) => !judges.has(v.name)), { env: h.env, session: undefined as any, finalText: '' });
    if (judges.size) results.push(...[...judges].map((name) => ({ name, pass: true, skipped: true }) as any));
    rows.push(`${which}: ${results.map((r: any) => `${r.name}=${r.skipped ? 'judge-not-run' : r.pass ? 'pass' : 'FAIL'}`).join(' ')}`);
    await h.dispose();
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`${task.id}\n  ${rows.join('\n  ')}`);
}
