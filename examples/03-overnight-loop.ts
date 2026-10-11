/**
 * Example 3 — an overnight backlog loop against a real model.
 *
 * Creates a tiny repo with a PLAN.md, then runs fresh-context episodes (one task
 * each) with harness verification, git commits per green task, parking and a
 * budget. Requires ANTHROPIC_API_KEY. Costs a few cents at low effort.
 *
 *   node examples/03-overnight-loop.ts [workdir]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { buildHarness, getBlueprint } from '../src/index.ts';

const dir = process.argv[2] ?? path.join(os.tmpdir(), `hf-backlog-${Date.now()}`);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'SPEC.md'), '# Spec\nA tiny string utility module `strings.mjs` exporting pure functions, each covered by `node test.mjs`.\n');
writeFileSync(path.join(dir, 'AGENTS.md'), '# Ops\n- Run checks: `node test.mjs`\n- ES modules only, no dependencies.\n');
writeFileSync(path.join(dir, 'PLAN.md'), '# Plan\n- [ ] Add `capitalize(s)` to strings.mjs with tests in test.mjs\n- [ ] Add `slugify(s)` (lowercase, non-alphanumerics → single dashes, trimmed) with tests\n');
writeFileSync(path.join(dir, 'strings.mjs'), '');
writeFileSync(path.join(dir, 'test.mjs'), "import * as s from './strings.mjs';\nconsole.log('ok');\n");
// test.mjs is the agent's own test file and gates each task. check.mjs is the harness's
// acceptance check for the whole objective: it is protected from edits and fails until both
// functions exist and behave, so the loop cannot finish on tests the agent wrote for itself.
writeFileSync(
  path.join(dir, 'check.mjs'),
  `import assert from 'node:assert/strict';
import * as s from './strings.mjs';
assert.equal(s.capitalize('hello world'), 'Hello world');
assert.equal(s.capitalize(''), '');
assert.equal(s.slugify('  Hello, World!  '), 'hello-world');
assert.equal(s.slugify('a--b__c'), 'a-b-c');
console.log('ok');
`,
);
execSync('git init -q && git add -A && git -c user.name=hf -c user.email=hf@local commit -qm init', { cwd: dir });

const spec = getBlueprint('overnight-backlog').build({ cwd: dir, verify: ['node test.mjs'], protect: ['check.mjs', '.harness/**'], effort: 'low', maxCostUsd: 2, maxWallClockMinutes: 20, environment: 'auto', network: 'none' });
spec.verifiers = [...(spec.verifiers ?? []), { name: 'acceptance', command: 'node check.mjs' }];
spec.outerLoop!.goalVerifiers = [...(spec.outerLoop!.goalVerifiers ?? []), 'acceptance'];
spec.outerLoop!.maxEpisodes = 6;
spec.outerLoop!.promptFiles = { plan: 'PLAN.md', specs: ['SPEC.md'], ops: 'AGENTS.md' };

const h = await buildHarness(spec, {});
console.log(h.describe().split('\n').slice(0, 10).join('\n'));
const result = await h.runLoop!();
console.log(`\nloop ${result.status}: ${result.episodes.length} episodes, $${result.costUsd.toFixed(3)}`);
for (const e of result.episodes) console.log(`  #${e.episode} ${e.outcome.padEnd(18)} ${e.task?.title ?? ''}`);
console.log(execSync('git log --oneline', { cwd: dir }).toString());
console.log(`workdir: ${dir}`);
