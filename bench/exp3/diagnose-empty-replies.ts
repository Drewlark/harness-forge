/**
 * Stage 2 diagnosis (bench/exp3/PROTOCOL.md): rebuilds the request that preceded the first
 * reasoning-only reply (no text, no tool call) in each dev-split gpt-oss-20b run of arms A and F
 * that ended on empty replies, and writes the OpenAI-format request bodies, so they can be sent
 * to OpenRouter again to see whether the reply depends on the request or on where it is routed.
 * Reads dev-split runs only.
 *
 *   node bench/exp3/diagnose-empty-replies.ts <out-dir>
 *   for f in <out-dir>/*.json; do curl -sS https://openrouter.ai/api/v1/chat/completions \
 *     -H "Authorization: Bearer $OPENROUTER_API_KEY" -H 'Content-Type: application/json' --data-binary @$f; done
 *
 * The system prompt and tools are not in the journal, so they are rebuilt from the same arm
 * configuration with a scripted model; the messages come from the journal.
 */
import { readFileSync, writeFileSync, mkdtempSync, cpSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { buildHarness } from '../../src/compose/build.ts';
import { ScriptedProvider } from '../../src/providers/scripted.ts';
import { OpenAICompatibleProvider } from '../../src/providers/openai-compatible.ts';
import { arm3Spec } from './arms.ts';
import { loadTasks3 } from './validate.ts';

const out = process.argv[2];
const split = JSON.parse(readFileSync('bench/exp3/split.json', 'utf8'));
const recs = readFileSync('bench/exp3/results/main.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
let n = 0;
for (const r of recs) {
  if (r.superseded || !split.dev.includes(r.task) || r.model !== 'openai/gpt-oss-20b' || r.arm === 'M' || !/consecutive empty/.test(r.reason ?? '')) continue;
  const [task] = loadTasks3([r.task]);
  const work = mkdtempSync(path.join(os.tmpdir(), 'replay-'));
  cpSync(path.join(task.dir, 'files'), work, { recursive: true });
  const spec = arm3Spec(r.arm, { model: r.model, cwd: work, maxTurns: 1, maxCostUsd: 1, maxMinutes: 1 });
  spec.components = spec.components.filter((c) => c.use !== 'providers/resilience');
  const sp = new ScriptedProvider([{ text: 'x' }]);
  const h = await buildHarness(spec, { task: task.instruction, provider: sp });
  await h.run(task.instruction).catch(() => {});
  await h.dispose();
  const base = sp.requests[0];
  const events = gunzipSync(readFileSync(`bench/exp3/results/main-transcripts/${r.runId}.jsonl.gz`)).toString().trim().split('\n').map((l) => JSON.parse(l));
  const msgs: any[] = [];
  for (const e of events) {
    if (e.type === 'model.response' && !e.text && e.stopReason === 'end_turn' && e.costUsd > 0) {
      const body = new OpenAICompatibleProvider({ apiKey: 'x' }).toBody({ ...base, messages: [...msgs] });
      writeFileSync(path.join(out, `${r.runId}__${n++}.json`), JSON.stringify({ ...body, usage: { include: true } }));
      break; // the first reasoning-only reply of each run
    }
    if (e.type === 'message') msgs.push(e.message);
  }
}
console.log(`wrote ${n} request bodies`);
