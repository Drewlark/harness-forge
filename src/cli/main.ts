#!/usr/bin/env node
/**
 * hforge — assemble, inspect and run agent harnesses.
 *
 *   hforge doctor                              check runtimes, SDKs, sandboxes, keys (presence only)
 *   hforge components [--category c] [--json]  list registered components with when-to-use
 *   hforge blueprints [--json]                 list blueprints
 *   hforge recommend "<task>" [hints] [--out spec.json]
 *   hforge init <blueprint> [params] [--out harness.json]
 *   hforge describe <spec.json|blueprint> [params]
 *   hforge run <spec.json|blueprint> "<task>" [params] [--dry-run]
 *   hforge loop <spec.json|blueprint> [params]
 *   hforge resume <spec.json|blueprint> <journal.jsonl>
 *   hforge report <journal.jsonl>
 *   hforge overlay claude-code|codex <spec.json|blueprint> [--dir .] [--dry-run]
 *   hforge design "<task>" [hints] [--context "repo notes"] [--out spec.json]   (LLM designer, validated against the catalog)
 *   hforge check-suite <suite-dir> [--require-solution] [--json]   (no-op agent must fail, reference solution must pass)
 *   hforge eval <suite-dir> --spec a.json [--spec b.json] [--trials 3] [--concurrency N] [--trial-minutes M] [--require-finished]  (paired comparison report)
 */
import { parseArgs } from 'node:util';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execSync } from 'node:child_process';
import { BLUEPRINTS, getBlueprint, type BlueprintParams } from '../compose/blueprints.ts';
import { buildHarness } from '../compose/build.ts';
import { listComponents, type ComponentCategory } from '../compose/registry.ts';
import { recommendHarness, specFromRecommendation, type TaskHints } from '../compose/recommend.ts';
import type { HarnessSpec } from '../compose/spec.ts';
import { loadJournal, resumeInput } from '../autonomy/journal.ts';
import { Session } from '../core/session.ts';
import { summarizeRun } from '../autonomy/notify.ts';

const OPTIONS = {
  json: { type: 'boolean' },
  category: { type: 'string' },
  out: { type: 'string' },
  dir: { type: 'string' },
  cwd: { type: 'string' },
  model: { type: 'string' },
  provider: { type: 'string' },
  'base-url': { type: 'string' },
  'api-key-env': { type: 'string' },
  'context-window': { type: 'string' },
  'call-timeout-minutes': { type: 'string' },
  'utility-model': { type: 'string' },
  effort: { type: 'string' },
  verify: { type: 'string', multiple: true },
  rubric: { type: 'string' },
  protect: { type: 'string', multiple: true },
  plan: { type: 'string' },
  output: { type: 'string' },
  env: { type: 'string' },
  network: { type: 'string' },
  'max-cost': { type: 'string' },
  'max-minutes': { type: 'string' },
  'max-turns': { type: 'string' },
  journal: { type: 'string' },
  notify: { type: 'string', multiple: true },
  metric: { type: 'string' },
  'read-only': { type: 'boolean' },
  subjective: { type: 'boolean' },
  'high-risk': { type: 'boolean' },
  untrusted: { type: 'boolean' },
  parallel: { type: 'boolean' },
  human: { type: 'boolean' },
  minutes: { type: 'string' },
  'dry-run': { type: 'boolean' },
  context: { type: 'string' },
  objective: { type: 'string' },
  spec: { type: 'string', multiple: true },
  trials: { type: 'string' },
  concurrency: { type: 'string' },
  'trial-minutes': { type: 'string' },
  'require-finished': { type: 'boolean' },
  'require-solution': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

function params(v: Record<string, any>): BlueprintParams {
  const num = (x?: string) => (x === undefined ? undefined : Number(x));
  return {
    model: v.model,
    provider: v.provider,
    baseURL: v['base-url'],
    apiKeyEnv: v['api-key-env'],
    contextWindow: num(v['context-window']),
    callTimeoutMs: v['call-timeout-minutes'] === undefined ? undefined : Number(v['call-timeout-minutes']) * 60_000,
    utilityModel: v['utility-model'],
    effort: v.effort,
    cwd: v.cwd,
    verify: v.verify,
    rubric: v.rubric,
    protect: v.protect,
    planFile: v.plan,
    outputFile: v.output,
    environment: v.env,
    network: v.network === undefined ? undefined : v.network === 'none' || v.network === 'all' ? v.network : { allow: String(v.network).split(',') },
    maxCostUsd: num(v['max-cost']),
    maxWallClockMinutes: num(v['max-minutes']),
    maxTurns: num(v['max-turns']),
    journal: v.journal,
    notify: v.notify?.map((n: string) => (n === 'console' || n === 'macos' ? n : n.startsWith('ntfy:') ? { ntfy: n.slice(5) } : n.startsWith('file:') ? { file: n.slice(5) } : { webhook: n })),
  };
}

async function loadSpec(ref: string, v: Record<string, any>): Promise<HarnessSpec> {
  if (!ref) throw new Error('missing <spec.json|blueprint> argument (see: hforge --help)');
  if (ref.endsWith('.json')) {
    const spec = JSON.parse(readFileSync(ref, 'utf8')) as HarnessSpec;
    if (v.cwd) spec.environment.cwd = v.cwd;
    if (v.model) spec.model.model = v.model;
    return spec;
  }
  if (/\.(ts|mjs|js)$/.test(ref)) {
    const mod = await import(pathToFileURL(path.resolve(ref)).href);
    const spec = typeof mod.default === 'function' ? await mod.default(params(v)) : mod.default;
    return spec as HarnessSpec;
  }
  return getBlueprint(ref).build(params(v));
}

/** loadJournal() reads a missing file as an empty journal; the CLI must not mistake that for a run. */
function journalFile(journal: string | undefined, usage: string): string {
  if (!journal) throw new Error(`missing <journal.jsonl> argument (usage: ${usage})`);
  if (!existsSync(journal)) throw new Error(`journal not found: ${journal}`);
  return journal;
}

function print(obj: unknown, json: boolean) {
  process.stdout.write(json ? JSON.stringify(obj, null, 2) + '\n' : String(obj) + '\n');
}

function which(bin: string): boolean {
  try {
    execSync(`command -v ${bin}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function main(argv: string[]) {
  const { values: v, positionals } = parseArgs({ args: argv, options: OPTIONS as any, allowPositionals: true, strict: false }) as { values: Record<string, any>; positionals: string[] };
  const [cmd, ...rest] = positionals;
  if (!cmd || v.help) {
    const doc = readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*?/, '').replace(/^ \* ?/gm, '');
    print(doc.trim(), false);
    return;
  }

  switch (cmd) {
    case 'doctor': {
      const hasPkg = (p: string) => existsSync(path.join(process.cwd(), 'node_modules', p)) || existsSync(new URL(`../../node_modules/${p}`, import.meta.url));
      const checks: Record<string, string | boolean> = {
        node: process.version,
        nodeTypeStripping: Number(process.versions.node.split('.')[0]) >= 23,
        '@anthropic-ai/sdk': hasPkg('@anthropic-ai/sdk'),
        openai: hasPkg('openai'),
        ANTHROPIC_API_KEY: !!process.env.ANTHROPIC_API_KEY,
        OPENAI_API_KEY: !!process.env.OPENAI_API_KEY,
        git: which('git'),
        ripgrep: which('rg'),
        'sandbox-exec (macOS seatbelt)': which('sandbox-exec'),
        'bwrap (Linux)': which('bwrap'),
        docker: which('docker'),
        'claude (Claude Code)': which('claude'),
        codex: which('codex'),
      };
      try {
        const envModule = '../env/index.ts';
        const mod: any = await import(envModule);
        if (mod.preflight) checks.environments = JSON.stringify(await mod.preflight());
      } catch {
        /* optional */
      }
      if (v.json) print(checks, true);
      else for (const [k, val] of Object.entries(checks)) print(`${val === false ? '✗' : '✓'} ${k}: ${val}`, false);
      return;
    }
    case 'components': {
      const comps = listComponents(v.category as ComponentCategory | undefined);
      if (v.json) return print(comps.map(({ build: _b, ...c }) => c), true);
      for (const c of comps) print(`${c.name}  [${c.category}, overhead: ${c.overhead}]\n  ${c.summary}\n  use when: ${c.whenToUse}${c.avoidWhen ? `\n  avoid when: ${c.avoidWhen}` : ''}\n`, false);
      return;
    }
    case 'blueprints': {
      if (v.json) return print(BLUEPRINTS.map(({ build: _b, ...b }) => b), true);
      for (const b of BLUEPRINTS) print(`${b.name} — ${b.topology}\n  ${b.summary}\n  fits: ${b.fits.join('; ')}\n  avoid: ${b.avoid.join('; ')}\n`, false);
      return;
    }
    case 'recommend': {
      const task = rest.join(' ');
      if (!task) throw new Error('usage: hforge recommend "<task description>"');
      const hints: TaskHints = {
        verifyCommands: v.verify,
        planFile: v.plan,
        metricCommand: v.metric,
        readOnly: v['read-only'],
        subjective: v.subjective,
        highRisk: v['high-risk'],
        untrustedInputs: v.untrusted,
        parallelizable: v.parallel,
        humanAvailable: v.human,
        expectedMinutes: v.minutes ? Number(v.minutes) : undefined,
      };
      const rec = recommendHarness(task, hints, params(v));
      if (v.out) {
        const spec = specFromRecommendation(rec);
        writeFileSync(v.out, JSON.stringify(spec, null, 2) + '\n');
      }
      if (v.json) return print(rec, true);
      print(
        [
          `Recommended blueprint: ${rec.blueprint}`,
          '',
          'Why:',
          ...rec.rationale.map((r) => `  - ${r}`),
          rec.patches.length ? '\nCustomizations:' : '',
          ...rec.patches.map((p) => `  - ${p.why}`),
          rec.warnings.length ? '\nWarnings:' : '',
          ...rec.warnings.map((w) => `  ! ${w}`),
          '\nAlternatives:',
          ...rec.alternatives.map((a) => `  - ${a.blueprint}: ${a.when}`),
          v.out ? `\nSpec written to ${v.out}` : '\nAdd --out harness.json to write the spec.',
        ]
          .filter((x) => x !== '')
          .join('\n'),
        false,
      );
      return;
    }
    case 'init': {
      const [name] = rest;
      if (!name) throw new Error('usage: hforge init <blueprint> [--out harness.json]');
      const spec = getBlueprint(name).build(params(v));
      const out = v.out ?? 'harness.json';
      writeFileSync(out, JSON.stringify(spec, null, 2) + '\n');
      print(`Wrote ${out} (blueprint ${name}). Edit it, then: hforge describe ${out} && hforge run ${out} "<task>"`, false);
      return;
    }
    case 'describe': {
      const spec = await loadSpec(rest[0], v);
      const h = await buildHarness({ ...spec, telemetry: {} }, { task: rest.slice(1).join(' ') || undefined });
      print(v.json ? JSON.stringify(spec, null, 2) : h.describe(), false);
      await h.dispose();
      return;
    }
    case 'run': {
      const [ref, ...taskParts] = rest;
      const task = taskParts.join(' ');
      if (!ref || !task) throw new Error('usage: hforge run <spec.json|blueprint> "<task>"');
      const spec = await loadSpec(ref, v);
      const h = await buildHarness(spec, { task });
      if (v['dry-run']) {
        print(h.describe(), false);
        return;
      }
      const ac = new AbortController();
      process.on('SIGINT', () => ac.abort('SIGINT'));
      const r = await new Session({ ...h.config, signal: ac.signal }).run(task);
      print(`\n${summarizeRun(r)}\n\n${r.finalText}`, false);
      if (spec.telemetry?.journal) print(`journal: ${path.resolve(h.env.cwd, spec.telemetry.journal)} (hforge report <journal>)`, false);
      await h.dispose();
      process.exitCode = r.status === 'completed' ? 0 : 2;
      return;
    }
    case 'loop': {
      const spec = await loadSpec(rest[0], v);
      if (!spec.outerLoop) throw new Error(`spec ${spec.name} has no outerLoop section (try the overnight-backlog blueprint)`);
      const h = await buildHarness(spec, { task: rest.slice(1).join(' ') || undefined });
      if (v['dry-run']) return print(h.describe(), false);
      const r = await h.runLoop!();
      print(`outer loop ${r.status}: ${r.episodes.length} episodes, $${r.costUsd.toFixed(2)}, ${(r.durationMs / 60000).toFixed(1)} min`, false);
      for (const e of r.episodes) print(`  #${e.episode} ${e.outcome} ${e.task?.title ?? ''} (${e.result.status})`, false);
      await h.dispose();
      process.exitCode = r.status === 'complete' ? 0 : 2;
      return;
    }
    case 'resume': {
      const [ref, journalArg] = rest;
      const journal = journalFile(journalArg, 'hforge resume <spec.json|blueprint> <journal.jsonl>');
      const spec = await loadSpec(ref, v);
      const loaded = loadJournal(journal);
      if (!loaded.events) throw new Error(`journal ${journal} contains no readable events; nothing to resume`);
      const input = resumeInput(loaded, { pending: 'interrupt' });
      if (!input) return print(`journal ${journal} shows a finished run (${loaded.result?.status}); nothing to resume`, false);
      const task = input.find((m) => m.meta?.kind === 'prompt' || m.meta?.kind === 'summary');
      const h = await buildHarness(spec, { task: task ? JSON.stringify(task.content).slice(0, 2000) : undefined });
      const r = await new Session({ ...h.config }).run(input);
      print(`\n${summarizeRun(r)}\n\n${r.finalText}`, false);
      return;
    }
    case 'report': {
      const journal = journalFile(rest[0], 'hforge report <journal.jsonl>');
      try {
        const telemetryModule = '../telemetry/index.ts';
        const mod: any = await import(telemetryModule);
        if (mod.renderRunReport) return print(await mod.renderRunReport(journal), false);
      } catch {
        /* fall back */
      }
      const loaded = loadJournal(journal);
      print(loaded.result ? summarizeRun(loaded.result) : `incomplete run: ${loaded.events} events, last epoch ${loaded.lastEpoch}`, false);
      return;
    }
    case 'overlay': {
      const [target, ref] = rest;
      const spec = await loadSpec(ref, v);
      const dir = path.resolve(v.dir ?? spec.environment.cwd ?? '.');
      mkdirSync(dir, { recursive: true });
      if (target !== 'claude-code' && target !== 'codex') throw new Error('usage: hforge overlay claude-code|codex <spec.json|blueprint> [--dir .] [--dry-run]');
      const ov = await import('../overlays/index.ts');
      if (v.objective) spec.description = v.objective;
      const overlay = ov.overlaySpecFromHarnessSpec(spec);
      const plan = v['dry-run']
        ? target === 'codex'
          ? await ov.planCodexOverlay(overlay, dir)
          : await ov.planClaudeCodeOverlay(overlay, dir)
        : target === 'codex'
          ? await ov.generateCodexOverlay(overlay, dir)
          : await ov.generateClaudeCodeOverlay(overlay, dir);
      print(v.json ? JSON.stringify(plan, null, 2) : `${ov.formatPlan(plan)}${v['dry-run'] ? '\n\n(dry run — nothing written)' : ''}`, false);
      return;
    }
    case 'design': {
      const task = rest.join(' ');
      if (!task) throw new Error('usage: hforge design "<task>" [hints] [--context "repo notes"] [--out spec.json]');
      const { designHarness } = await import('../compose/designer.ts');
      const { createProvider } = await import('../compose/build.ts');
      const p = params(v);
      const provider = createProvider({ provider: p.provider ?? 'anthropic', model: p.model ?? 'claude-opus-5', baseURL: p.baseURL, apiKeyEnv: p.apiKeyEnv });
      const res = await designHarness(task, {
        provider,
        model: p.model ?? 'claude-opus-5',
        params: p,
        context: v.context,
        hints: { verifyCommands: v.verify, planFile: v.plan, metricCommand: v.metric, readOnly: v['read-only'], subjective: v.subjective, highRisk: v['high-risk'], untrustedInputs: v.untrusted, parallelizable: v.parallel, humanAvailable: v.human, expectedMinutes: v.minutes ? Number(v.minutes) : undefined },
      });
      const out = v.out ?? 'harness.json';
      writeFileSync(out, JSON.stringify(res.spec, null, 2) + '\n');
      print(`${res.rationale}\n\n${res.problems.length ? `problems: ${res.problems.join('; ')}\n` : ''}Spec written to ${out} (attempts: ${res.attempts}). Audit with: hforge describe ${out} "<task>"`, false);
      return;
    }
    case 'check-suite': {
      const [suiteDir] = rest;
      if (!suiteDir) throw new Error('usage: hforge check-suite <suite-dir> [--require-solution] [--concurrency N] [--json]');
      const { loadSuiteDir, checkSuite } = await import('../evals/index.ts');
      const suite = await loadSuiteDir(suiteDir);
      if (!suite.tasks.length) throw new Error(`no tasks found in ${suiteDir} (expected <task>/instruction.md subdirectories)`);
      const report = await checkSuite(suite, { requireSolution: v['require-solution'], concurrency: v.concurrency ? Number(v.concurrency) : undefined });
      print(v.json ? report : report.markdown, Boolean(v.json));
      if (!report.ok) process.exitCode = 1;
      return;
    }
    case 'eval': {
      const [suiteDir] = rest;
      const specs: string[] = v.spec ?? [];
      if (!suiteDir || !specs.length) throw new Error('usage: hforge eval <suite-dir> --spec a.json [--spec b.json] [--trials 3] [--concurrency N] [--trial-minutes M] [--require-finished] [--json]');
      const { loadSuiteDir, compareHarnesses, renderComparisonMarkdown, variantLabels } = await import('../evals/index.ts');
      const suite = await loadSuiteDir(suiteDir);
      if (!suite.tasks.length) throw new Error(`no tasks found in ${suiteDir} (expected <task>/instruction.md subdirectories)`);
      const loaded = await Promise.all(specs.map(async (ref) => ({ ref, spec: await loadSpec(ref, v) })));
      // Specs from the same blueprint share a name; without distinct labels one variant would replace the other.
      const labels = variantLabels(loaded.map(({ ref, spec }) => ({ ref, name: spec.name })));
      const variants: Record<string, any> = {};
      for (const [i, { spec }] of loaded.entries()) {
        variants[labels[i]] = async (task: { prompt: string }, env: any) => (await buildHarness({ ...spec, telemetry: {} }, { env, task: task.prompt })).config;
      }
      const { harnessCard, renderHarnessCards } = await import('../compose/harness-card.ts');
      const cards = Object.fromEntries(loaded.map(({ spec }, i) => [labels[i], harnessCard(spec)]));
      const report = await compareHarnesses({
        suite,
        variants,
        trials: v.trials ? Number(v.trials) : 3,
        // Local models serve one request at a time: use --concurrency 1 so timeouts measure the model, not the queue.
        concurrency: v.concurrency ? Number(v.concurrency) : undefined,
        timeoutMs: v['trial-minutes'] ? Number(v['trial-minutes']) * 60_000 : undefined,
        requireFinished: v['require-finished'],
        envFactory: undefined,
      } as any);
      // Every report says exactly which harness produced each number.
      report.markdown += `\n${renderHarnessCards(cards)}`;
      print(v.json ? { ...report, cards } : report.markdown, Boolean(v.json));
      return;
    }
    default:
      throw new Error(`unknown command "${cmd}" (try: hforge --help)`);
  }
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`hforge: ${(e as Error).message}\n`);
  process.exitCode = 1;
});
