/**
 * Example 5 — does each component improve results enough to justify it? (scripted, no API key)
 *
 * Harness components encode assumptions about what the model can't do; they
 * expire as models improve. This runs a small suite with a full harness and
 * with each component removed, then prints the marginal effect of each.
 *
 * The scripted "model" here only finishes properly when the stop gate pushes it
 * (it stops early otherwise), so removing the stop gate drops success from 100% to
 * 0% while removing the planning plugin changes nothing. With only 4 tasks, even
 * that 4/0 split is reported as "no detectable effect" (sign test p = 0.125): the
 * verdict requires statistical evidence, not just a large difference.
 *
 *   node examples/05-ablation.ts
 */
import { ScriptedProvider, fsTools, stopGate, customVerifier, planningPlugin } from '../src/index.ts';
import { defineSuite, outputMatchGrader, runAblation } from '../src/evals/index.ts';

const provider = () =>
  new ScriptedProvider(
    [
      (req) => {
        const pushed = JSON.stringify(req.messages).includes('Verification failed');
        if (!pushed && !JSON.stringify(req.messages).includes('attempted')) return { text: 'attempted — probably fine' };
        return { toolCalls: [{ name: 'write', input: { path: 'done.txt', content: 'yes' } }] };
      },
      { text: 'DONE' },
    ],
    { onExhausted: 'repeat-last' },
  );

const suite = defineSuite('toy', ['a', 'b', 'c', 'd'].map((id) => ({ id, prompt: `task ${id}: create done.txt`, graders: [outputMatchGrader('DONE')] })));
const doneExists = customVerifier('done-file', async ({ env }) => env.exists('done.txt'));

const report = await runAblation({
  suite,
  trials: 2,
  base: () => ({ provider: provider(), model: 'scripted', tools: fsTools(), plugins: [stopGate({ verifiers: [doneExists] }), planningPlugin()] }),
  components: {
    'stop-gate': (cfg) => ({ ...cfg, plugins: cfg.plugins?.filter((p) => p.name !== 'stop-gate') }),
    planning: (cfg) => ({ ...cfg, plugins: cfg.plugins?.filter((p) => p.name !== 'planning') }),
  },
});
console.log(report.markdown);
