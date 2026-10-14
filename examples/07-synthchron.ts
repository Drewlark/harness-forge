/**
 * Example 7 — a generated reconstruction suite (synthchron) worked in a shell.
 *
 * Each seed is a fresh synthetic language family. The agent gets the daughter
 * wordlists, a shell, and `tools/sca.py` for testing its own sound-change
 * hypotheses; it must write a rooted tree to answer.json, which a program scores
 * against the true tree on the host. Difficulty is generator flags, so turn it up
 * when a model saturates.
 *
 * Needs a checkout that contains the synthchron package (Python 3.9+, stdlib only):
 *
 *   SYNTHCHRON_DIR=~/WiktionaryParser node examples/07-synthchron.ts
 *       scripted agent: looks at the data, runs the applier once, answers with an
 *       honest polytomy (valid, but not the tree) — exercises the whole pipeline with no model
 *
 *   SYNTHCHRON_DIR=… MODEL=gemma4:26b-nvfp4 BASE_URL=http://localhost:11434/v1 SEEDS=1,2,3 TIPS=6 \
 *     node examples/07-synthchron.ts
 */
import { ScriptedProvider, fsTools } from '../src/index.ts';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.ts';
import { bashTool } from '../src/tools/shell.ts';
import { protectedPaths } from '../src/autonomy/integrity.ts';
import { runEval, synthchronSuite, type HarnessFactory } from '../src/evals/index.ts';
import type { ModelProvider } from '../src/core/types.ts';

const dir = process.env.SYNTHCHRON_DIR;
if (!dir) {
  console.error('set SYNTHCHRON_DIR to a checkout containing the synthchron/ package');
  process.exit(2);
}
const seeds = (process.env.SEEDS ?? '7').split(',').map(Number);
const suite = await synthchronSuite({ packageDir: dir, seeds, gen: { tips: Number(process.env.TIPS ?? 5) }, passAt: Number(process.env.PASS_AT ?? 1) });

const live = process.env.MODEL;
const scripted = (): ModelProvider =>
  new ScriptedProvider([
    { text: 'Look at the data first.', toolCalls: [{ name: 'bash', input: { command: 'ls task/wordlists && head -5 task/wordlists/A.tsv && wc -l task/wordlists/*.tsv' } }] },
    {
      text: 'Try a hypothesis with the applier.',
      toolCalls: [{ name: 'bash', input: { command: "printf 'V = a e i o u\\np > f / V _ V\\n' > rules.sc && printf 'apa\\tafa\\npa\\tpa\\n' > pairs.tsv && python3 tools/sca.py rules.sc --check pairs.tsv" } }],
    },
    {
      text: 'Not enough evidence for any grouping; answer with a polytomy.',
      toolCalls: [{ name: 'bash', input: { command: `python3 -c "import json; t=json.load(open('task/task.json')); L=sorted(t['lects']); json.dump({'tree': '(' + ','.join(L) + ');', 'split_order': ['+'.join(L)]}, open('answer.json', 'w'))" && cat answer.json` } }],
    },
    { text: 'Wrote answer.json.' },
  ]);

const harness: HarnessFactory = (task, env) => ({
  provider: live ? new OpenAICompatibleProvider({ baseURL: process.env.BASE_URL, apiKey: process.env.API_KEY ?? 'none', stream: true }) : scripted(),
  model: live ?? 'scripted',
  env,
  tools: [...fsTools(), bashTool({ maxTimeoutMs: 120_000 })],
  plugins: [protectedPaths({ patterns: (task.metadata?.protectedPaths as string[]) ?? ['task/**'], reason: 'The task data is read-only.' })],
  maxTurns: live ? 200 : 10,
});

const results = await runEval({ suite, harness, harnessName: live ?? 'scripted', trials: Number(process.env.TRIALS ?? 1), concurrency: 1 });
for (const t of results.trials) {
  console.log(`${t.taskId} trial ${t.trial}: ${t.pass ? 'PASS' : 'fail'} (${t.status}, ${t.turns} turns, ${t.toolCalls} tool calls) score ${t.score.toFixed(2)}`);
  for (const g of t.graders) console.log(`  ${g.name}: ${g.feedback}`);
  if (!live)
    for (const e of t.events)
      if (e.type === 'tool.end') console.log(`  $ ${String((e.call.input as { command?: string }).command ?? e.call.name).slice(0, 60)}…\n    ${String(e.result.content).trim().split('\n').slice(0, 3).join('\n    ')}`);
}
const s = results.summary;
console.log(`pass@1 ${(s.pass1.estimate * 100).toFixed(0)}%, mean topology ${s.meanScore.estimate.toFixed(2)} over ${s.trials} trial(s)`);
