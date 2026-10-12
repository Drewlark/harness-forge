/**
 * Checks every composed spec in bench/exp4/composed/ builds into a harness (offline, scripted
 * model) with the experiment's overrides applied, and lists what each one uses.
 *
 *   node bench/exp4/check-composed.ts
 */
import { readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHarness } from '../../src/compose/build.ts';
import { ScriptedProvider } from '../../src/providers/scripted.ts';
import { COMPOSED_DIR, composedSpec } from './run.ts';
import { loadTasks4, workspace4 } from './validate.ts';

let failed = 0;
const ids = readdirSync(COMPOSED_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
for (const task of loadTasks4()) {
  if (!ids.includes(task.id)) {
    console.log(`${task.id}: MISSING composed spec`);
    failed++;
    continue;
  }
  const work = workspace4(task);
  try {
    const spec = composedSpec(task, 'C', work, path.join(os.tmpdir(), `check-${task.id}.jsonl`), { maxRunCost: 0.2, maxCalls: 60, maxMinutes: 15 });
    spec.model.model = 'scripted';
    const h = await buildHarness(spec, { task: task.brief, provider: new ScriptedProvider([{ text: 'x' }]) });
    const tools = (h.config.tools ?? []).map((t) => t.name);
    console.log(`${task.id}: ok  blueprint=${spec.blueprint ?? '-'}  components=[${h.components.join(', ')}]  verifiers=[${(spec.verifiers ?? []).map((v) => v.name).join(', ')}]  tools=${tools.length}`);
    await h.dispose();
  } catch (e) {
    console.log(`${task.id}: FAIL ${(e as Error).message}`);
    failed++;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
process.exitCode = failed ? 1 : 0;
