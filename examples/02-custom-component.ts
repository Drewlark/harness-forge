/**
 * Example 2 — writing your own component and composing it into a blueprint.
 *
 * A component is a HarnessPlugin: hooks (policy / transform / observer tiers),
 * tools and frozen system sections. This one forbids editing lockfiles, adds a
 * `changelog` tool, and reminds the agent every 10 turns to update the changelog.
 *
 *   node examples/02-custom-component.ts            (scripted, no API key)
 */
import { buildHarness, getBlueprint, registerComponent, defineTool, s, ok, ScriptedProvider, MemoryEnvironment, type HarnessPlugin } from '../src/index.ts';

function lockfileGuard(opts: { files?: string[] } = {}): HarnessPlugin {
  const files = opts.files ?? ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock'];
  return {
    name: 'lockfile-guard',
    systemSections: [{ id: 'lockfiles', text: `Never edit lockfiles (${files.join(', ')}) by hand; use the package manager.` }],
    tools: [
      defineTool<{ entry: string }>({
        name: 'changelog',
        description: 'Append a line to CHANGELOG.md describing a user-visible change.',
        inputSchema: s.object({ entry: s.string('One line, imperative mood') }),
        async execute({ entry }, ctx) {
          const prev = (await ctx.env.exists('CHANGELOG.md')) ? await ctx.env.readFile('CHANGELOG.md') : '# Changelog\n';
          await ctx.env.writeFile('CHANGELOG.md', `${prev}- ${entry}\n`);
          return ok('added');
        },
      }),
    ],
    hooks: [
      {
        event: 'tool.call',
        name: 'lockfile-guard:deny',
        tier: 'policy',
        priority: 20,
        handler: ({ payload }) => {
          const p = (payload.call.input as { path?: string })?.path ?? '';
          if (files.some((f) => p.endsWith(f))) return { decision: 'deny', reason: `${p} is a lockfile; run the package manager instead.` };
        },
      },
      {
        event: 'turn.end',
        name: 'lockfile-guard:changelog-reminder',
        tier: 'observer',
        handler: ({ payload }) => (payload.turn % 10 === 0 ? { addContext: 'Reminder: record user-visible changes with the changelog tool.' } : undefined),
      },
    ],
  };
}

// Register it so specs can use it by name — same as built-ins.
registerComponent({
  name: 'custom/lockfile-guard',
  category: 'guardrails',
  summary: 'Denies manual lockfile edits and provides a changelog tool with periodic reminders.',
  whenToUse: 'JavaScript/Rust repos where agents tend to hand-edit lockfiles.',
  overhead: 'none',
  build: (o) => ({ plugins: [lockfileGuard(o)] }),
});

const spec = getBlueprint('minimal').build({});
spec.components.push({ use: 'custom/lockfile-guard' });

const env = new MemoryEnvironment({ 'package-lock.json': '{}' });
const provider = new ScriptedProvider([
  { toolCalls: [{ name: 'write', input: { path: 'package-lock.json', content: '{"hacked":true}' } }] },
  { toolCalls: [{ name: 'changelog', input: { entry: 'Add retry to fetch client' } }] },
  { text: 'Done.' },
]);
const h = await buildHarness({ ...spec, telemetry: {} }, { provider, env, task: 'Add retries' });
console.log(h.describe().split('\n').slice(0, 8).join('\n'));
const r = await h.run('Add retries to the fetch client');
console.log('\nstatus:', r.status);
console.log('lockfile untouched:', (await env.readFile('package-lock.json')) === '{}');
console.log(await env.readFile('CHANGELOG.md'));
