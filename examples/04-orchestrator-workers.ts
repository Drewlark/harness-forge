/**
 * Example 4 — orchestrator–workers for wide, read-only research (scripted, no API key).
 *
 * The lead plans independent subtasks as JSON, read-only workers run in parallel
 * in fresh contexts, and the lead synthesizes their condensed reports. Swap the
 * ScriptedProviders for AnthropicProvider to run it for real.
 *
 *   node examples/04-orchestrator-workers.ts
 */
import { ScriptedProvider, MemoryEnvironment, fsTools, searchTools, textOf } from '../src/index.ts';
import { agentRunner, orchestratorWorkers } from '../src/orchestration/index.ts';

const env = new MemoryEnvironment({
  'services/auth/README.md': 'Auth service. Tokens expire after 15 minutes. Uses bcrypt.',
  'services/billing/README.md': 'Billing service. Retries webhooks 5 times with exponential backoff.',
  'services/search/README.md': 'Search service. Reindexes nightly at 02:00 UTC.',
});

const lead = new ScriptedProvider([
  (req) => {
    const prompt = textOf(req.messages[0].content);
    if (prompt.includes('Decompose the task')) {
      return {
        text: JSON.stringify({
          subtasks: ['auth', 'billing', 'search'].map((s) => ({ id: s, objective: `Summarize the ${s} service's operational behavior`, output: 'two bullet points with file paths', boundaries: `only services/${s}/` })),
          rationale: 'Three independent services, one worker each.',
        }),
      };
    }
    return { text: `## Operational summary\n${prompt.match(/- services\/.*$/gm)?.join('\n') ?? prompt.slice(0, 400)}` };
  },
], { onExhausted: 'repeat-last' });

const worker = new ScriptedProvider(
  [
    (req) => {
      const brief = textOf(req.messages[0].content);
      const svc = brief.match(/services\/(\w+)/)?.[1] ?? 'auth';
      const sawResult = req.messages.some((m) => m.content.some((p) => p.type === 'tool_result'));
      if (!sawResult) return { toolCalls: [{ name: 'read', input: { path: `services/${svc}/README.md` } }] };
      const fileText = JSON.stringify(req.messages.at(-1)!.content).match(/\\t([^"\\]+)/)?.[1] ?? '';
      return { text: `- services/${svc}/README.md: ${fileText}` };
    },
  ],
  { onExhausted: 'repeat-last' },
);

const topology = orchestratorWorkers({
  lead: agentRunner({ provider: lead, model: 'lead', env, name: 'lead' }),
  workers: agentRunner({ provider: worker, model: 'worker', env, tools: [...fsTools(), ...searchTools()], name: 'worker' }),
  maxWorkers: 5,
});

const result = await topology('Produce an operational summary of every service in this repo.');
console.log('plan:', result.plan?.subtasks.map((s) => s.id).join(', '));
console.log('workers:', result.workers.map((w) => `${w.label}:${w.result.status}`).join(' '));
console.log(`\n${result.finalText}\n`);
console.log(`status ${result.status}, total model calls: lead ${lead.callCount}, workers ${worker.callCount}`);
