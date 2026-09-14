/**
 * Generate catalog docs from the live registry, blueprints and prompt library:
 *   docs/COMPONENTS.md, plugin/skills/harness-forge/references/{components,blueprints,prompt-snippets}.md
 * Run: node scripts/gen-docs.ts
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import '../src/index.ts'; // registers all components
import { listComponents } from '../src/compose/registry.ts';
import { BLUEPRINTS } from '../src/compose/blueprints.ts';
import { ALL_SNIPPETS } from '../src/prompts/library.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const refs = path.join(root, 'plugin/skills/harness-forge/references');

function components(): string {
  const byCat = new Map<string, ReturnType<typeof listComponents>>();
  for (const c of listComponents()) byCat.set(c.category, [...(byCat.get(c.category) ?? []), c]);
  const lines = [
    '# Component catalog',
    '',
    '_Generated from the registry (`node scripts/gen-docs.ts`). Use a component in a spec as `{ "use": "<name>", "with": { ...options } }`._',
    '',
    '| Component | Category | Overhead | Summary |',
    '|---|---|---|---|',
    ...listComponents().map((c) => `| \`${c.name}\` | ${c.category} | ${c.overhead} | ${c.summary.replace(/\|/g, '\\|')} |`),
    '',
  ];
  for (const [cat, list] of byCat) {
    lines.push(`## ${cat}`, '');
    for (const c of list) {
      lines.push(`### \`${c.name}\``, '', c.summary, '', `- **Use when:** ${c.whenToUse}`);
      if (c.avoidWhen) lines.push(`- **Avoid when:** ${c.avoidWhen}`);
      if (c.evidence) lines.push(`- **Evidence:** ${c.evidence}`);
      lines.push(`- **Overhead:** ${c.overhead}`);
      if (c.options && Object.keys(c.options).length) {
        lines.push('- **Options:**');
        for (const [k, v] of Object.entries(c.options)) lines.push(`  - \`${k}\`${v ? `: ${v}` : ''}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

function blueprints(): string {
  const lines = ['# Blueprints', '', '_Generated. Create a spec with `hforge init <name> [--verify "<cmd>"]... --out harness.json`._', ''];
  for (const b of BLUEPRINTS) {
    const spec = b.build({ verify: ['<your check command>'] });
    lines.push(
      `## \`${b.name}\``,
      '',
      b.summary,
      '',
      `- **Topology:** ${b.topology}`,
      `- **Fits:** ${b.fits.join('; ')}`,
      `- **Avoid:** ${b.avoid.join('; ')}`,
      `- **Evidence:** ${b.evidence.join('; ')}`,
      `- **Tools preset:** ${spec.tools.preset}${spec.tools.add?.length ? ` + ${spec.tools.add.join(', ')}` : ''}`,
      `- **Components:** ${spec.components.map((c) => `\`${c.use}\``).join(', ')}`,
      `- **Context:** ${spec.context?.strategy ?? 'none'} · **Permissions:** ${spec.permissions ? `${spec.permissions.mode}/${spec.permissions.approver ?? '-'}` : 'none'} · **Limits:** ${JSON.stringify(spec.limits ?? {})}`,
      spec.outerLoop ? `- **Outer loop:** ${JSON.stringify(spec.outerLoop.tasks)}, park after ${spec.outerLoop.parkAfter}, circuit breaker ${spec.outerLoop.maxConsecutiveFailures}` : '',
      '',
    );
  }
  return lines.filter((l) => l !== undefined).join('\n');
}

function snippets(): string {
  const lines = ['# Prompt snippets', '', '_Generated from `src/prompts/library.ts`. Include in a spec via `"prompts": ["<id>", ...]`. Snippets record their source and the model generation they were tuned for — re-evaluate after model upgrades._', ''];
  for (const s of ALL_SNIPPETS) {
    lines.push(`## \`${s.id}\``, '', `Source: ${s.source}${s.tunedFor ? ` · tuned for: ${s.tunedFor}` : ''}`, s.notes ? `\nNote: ${s.notes}` : '', '', '```text', s.text, '```', '');
  }
  return lines.join('\n');
}

writeFileSync(path.join(root, 'docs/COMPONENTS.md'), components());
writeFileSync(path.join(refs, 'components.md'), components());
writeFileSync(path.join(refs, 'blueprints.md'), blueprints());
writeFileSync(path.join(refs, 'prompt-snippets.md'), snippets());
console.log('generated docs/COMPONENTS.md and skill references (components, blueprints, prompt-snippets)');
