/**
 * Blueprints — parameterized HarnessSpecs for recurring task archetypes.
 *
 * A blueprint is a starting point, not a framework: it returns a plain spec you
 * can print, edit, ablate and diff. Each blueprint documents what it's for,
 * what it deliberately leaves out, and the evidence behind its shape.
 */
import type { Effort } from '../core/types.ts';
import type { ComponentRef, HarnessSpec, VerifierSpec } from './spec.ts';

export interface BlueprintParams {
  model?: string;
  provider?: HarnessSpec['model']['provider'];
  baseURL?: string;
  apiKeyEnv?: string;
  /** Served context window for openai-compatible models (see HarnessSpec model.contextWindow). */
  contextWindow?: number;
  /** Per-call model timeout (see HarnessSpec model.callTimeoutMs). */
  callTimeoutMs?: number;
  utilityModel?: string;
  effort?: Effort;
  cwd?: string;
  /** Shell commands that must pass for the work to count as done (tests, typecheck, build). */
  verify?: string[];
  /** Rubric for an LLM judge verifier (subjective deliverables). */
  rubric?: string;
  /** Globs the agent must not modify. */
  protect?: string[];
  maxCostUsd?: number;
  maxWallClockMinutes?: number;
  maxTurns?: number;
  environment?: HarnessSpec['environment']['kind'];
  network?: HarnessSpec['environment']['network'];
  /** Plan / backlog file for loop blueprints. */
  planFile?: string;
  /** Output file for report-style blueprints. */
  outputFile?: string;
  journal?: string;
  notify?: Array<'console' | 'macos' | { webhook: string } | { ntfy: string } | { file: string }>;
}

export interface Blueprint {
  name: string;
  summary: string;
  fits: string[];
  avoid: string[];
  topology: string;
  evidence: string[];
  build(p?: BlueprintParams): HarnessSpec;
}

const DEFAULT_MODEL = 'claude-opus-5';

function model(p: BlueprintParams, fallbackEffort?: Effort): HarnessSpec['model'] {
  return {
    provider: p.provider ?? 'anthropic',
    model: p.model ?? DEFAULT_MODEL,
    baseURL: p.baseURL,
    apiKeyEnv: p.apiKeyEnv,
    contextWindow: p.contextWindow,
    callTimeoutMs: p.callTimeoutMs,
    // Side calls (judges, approvers, summaries) use the main model unless a cheaper utility model is chosen explicitly.
    utilityModel: p.utilityModel,
    effort: p.effort ?? fallbackEffort,
  };
}

function commandVerifiers(p: BlueprintParams): VerifierSpec[] {
  return (p.verify ?? []).map((command, i) => ({ name: `check${i + 1}`, command }));
}

const SCRIPT_EXT = /\.(?:[cm]?[jt]sx?|py|rb|sh|bash|zsh|go|rs|php|pl|lua|exs?|java|kt|swift)$/;

/**
 * Workspace files and globs named in the verify commands (e.g. `node test.mjs`,
 * `pytest tests/test_api.py`, `node --test 'spec/**'`). They are verification
 * assets, so they get protected even when they miss the blueprint's default test
 * globs. Absolute paths, URLs and option flags are ignored.
 */
export function verifyAssets(verify: string[] = []): string[] {
  const out = new Set<string>();
  for (const command of verify) {
    for (const raw of command.split(/\s+|&&|\|\||;|\|/)) {
      const tok = raw.replace(/^['"]|['"]$/g, '').replace(/^\.\//, '');
      if (!tok || tok.startsWith('-') || tok.startsWith('/') || tok.includes('://') || tok.includes('$') || tok.includes('=')) continue;
      if (/[*?]/.test(tok) || SCRIPT_EXT.test(tok)) out.add(tok);
    }
  }
  return [...out];
}

function protect(p: BlueprintParams, defaults: string[]): string[] {
  return p.protect ?? [...new Set([...defaults, ...verifyAssets(p.verify)])];
}

function limits(p: BlueprintParams, d: { cost: number; minutes: number; turns: number }): HarnessSpec['limits'] {
  return { maxCostUsd: p.maxCostUsd ?? d.cost, maxWallClockMinutes: p.maxWallClockMinutes ?? d.minutes, maxTurns: p.maxTurns ?? d.turns };
}

function telemetry(p: BlueprintParams, name: string): HarnessSpec['telemetry'] {
  return { journal: p.journal ?? `.harness/runs/${name}-${Date.now()}.jsonl`, console: true };
}

const notifyRef = (p: BlueprintParams): ComponentRef[] => (p.notify?.length ? [{ use: 'autonomy/notify', with: { channels: p.notify, minLevel: 'done' } }] : []);

export const BLUEPRINTS: Blueprint[] = [
  {
    name: 'minimal',
    summary: 'Baseline agent: read/write/edit + bash, no scaffolding. The control arm for ablations and a surprisingly strong default for frontier models on small tasks.',
    fits: ['small well-specified tasks', 'A/B baseline for any other blueprint', 'quick scripts and one-off edits'],
    avoid: ['unattended multi-hour work', 'tasks where "done" must be verified'],
    topology: 'single agent',
    evidence: ['mini-swe-agent (~100 lines, bash only) >74% SWE-bench Verified', 'Vercel d0: removing 80% of tools raised success 80%→100%'],
    build: (p = {}) => ({
      name: 'minimal',
      blueprint: 'minimal',
      model: { ...model(p), profile: 'minimal' },
      environment: { kind: p.environment ?? 'local', cwd: p.cwd },
      tools: { preset: 'minimal' },
      // Declared for evals/outer loops; the minimal harness itself doesn't gate on them.
      verifiers: commandVerifiers(p),
      components: [{ use: 'providers/resilience' }],
      limits: limits(p, { cost: 5, minutes: 60, turns: 100 }),
      telemetry: { journal: p.journal, console: true },
    }),
  },
  {
    name: 'autonomous-coding',
    summary: 'Single-writer coding agent that runs to verified completion without human nudges: goal tracking with harness verification, stuck recovery, integrity guards, checkpoints, escalating context, deny-and-continue permissions, budgets.',
    fits: ['feature implementation with tests', 'bug fixes', 'refactors that fit one session (≲ a few hours)'],
    avoid: ['multi-day backlogs (use overnight-backlog)', 'no way to verify completion (add a rubric judge)'],
    topology: 'single writer + harness verification (+ optional fresh-context judge)',
    evidence: [
      'Single agent wins for coupled, sequential work (arXiv 2512.08296; Cognition "writes stay single-threaded")',
      'Verification loops + loop detection drove LangChain +13.7pp on Terminal-Bench 2.0 with a fixed model',
      'Explicit impossible exit cut test tampering 54%→9% (ImpossibleBench)',
    ],
    build: (p = {}) => ({
      name: 'autonomous-coding',
      blueprint: 'autonomous-coding',
      description: 'Autonomous single-writer coding harness with harness-verified completion.',
      model: model(p, 'high'),
      environment: { kind: p.environment ?? 'auto', cwd: p.cwd, network: p.network ?? 'all' },
      tools: { preset: 'coding' },
      prompts: ['autonomous-framing', 'context-awareness', 'anti-reward-hacking'],
      verifiers: [...commandVerifiers(p), ...(p.rubric ? [{ name: 'review', judge: { rubric: p.rubric } } as VerifierSpec] : []), { name: 'diff-integrity', diffIntegrity: true }],
      components: [
        { use: 'providers/resilience' },
        { use: 'autonomy/goal' },
        { use: 'autonomy/auto-continue' },
        { use: 'autonomy/stuck-detector', with: { ladder: 'default' } },
        { use: 'autonomy/protected-paths', with: { patterns: protect(p, ['tests/**', '**/*.test.*', '**/*_test.*', '**/test_*.py', '.github/**', '.harness/**']) } },
        { use: 'autonomy/operator-controls' },
        { use: 'autonomy/git-checkpoints', with: { on: ['stop', 'compact'] } },
        { use: 'context/artifact-tracker' },
        { use: 'telemetry/run-report' },
        { use: 'context/awareness' },
        ...notifyRef(p),
      ],
      context: { strategy: 'escalating' },
      permissions: { mode: 'autonomous', approver: 'deny' },
      limits: limits(p, { cost: 25, minutes: 180, turns: 400 }),
      telemetry: telemetry(p, 'autonomous-coding'),
    }),
  },
  {
    name: 'overnight-backlog',
    summary: 'Ralph-style outer loop: one task per fresh-context episode from a markdown plan, harness verification per task, rollback on integrity violations, parking after repeated failures, commits per green task, circuit breaker and budgets.',
    fits: ['burning down a backlog overnight', 'greenfield builds from a spec + plan', 'large migrations split into checklist items'],
    avoid: ['a single tightly coupled change', 'no fast deterministic checks'],
    topology: 'outer loop of single-agent episodes (relay with durable state on disk)',
    evidence: [
      'Huntley Ralph loop; Anthropic C compiler (~2000 sessions, 16 agents); OpenAI 25h Codex run with plan files',
      'Anthropic long-running harness: one feature per session, verify end-to-end, commit, update progress',
      'State lives on disk and in git, not in the context window (all successful long runs)',
    ],
    build: (p = {}) => {
      const verifiers = commandVerifiers(p);
      return {
        name: 'overnight-backlog',
        blueprint: 'overnight-backlog',
        model: model(p, 'high'),
        environment: { kind: p.environment ?? 'auto', cwd: p.cwd, network: p.network ?? 'all' },
        tools: { preset: 'coding' },
        prompts: ['autonomous-framing', 'session-start-ritual', 'anti-reward-hacking', 'impossible-exit'],
        verifiers: [...verifiers, { name: 'diff-integrity', diffIntegrity: true }],
        components: [
          { use: 'providers/resilience' },
          { use: 'autonomy/auto-continue' },
          { use: 'autonomy/stop-gate', with: { verifiers: verifiers.map((v) => v.name), maxBlocks: 6 } },
          { use: 'autonomy/stuck-detector', with: { ladder: 'strict' } },
          { use: 'autonomy/protected-paths', with: { patterns: protect(p, ['tests/**', '**/*.test.*', '.harness/**']) } },
          { use: 'context/artifact-tracker' },
        { use: 'telemetry/run-report' },
          ...notifyRef(p),
        ],
        context: { strategy: 'escalating', with: { resetAfterCompactions: 1 } },
        permissions: { mode: 'autonomous', approver: 'deny' },
        limits: limits(p, { cost: 100, minutes: 8 * 60, turns: 2000 }),
        maxTurns: 150,
        telemetry: telemetry(p, 'overnight-backlog'),
        outerLoop: {
          tasks: { markdown: p.planFile ?? 'PLAN.md' },
          maxEpisodes: 200,
          parkAfter: 3,
          maxConsecutiveFailures: 5,
          taskVerifiers: verifiers.map((v) => v.name),
          goalVerifiers: verifiers.map((v) => v.name),
          integrity: ['diff-integrity'],
          git: { commit: true, rollbackOnIntegrityFailure: true, tagGreen: 'harness-green' },
          killFile: 'AGENT_STOP',
          promptFiles: { plan: p.planFile ?? 'PLAN.md', specs: ['SPEC.md'], ops: 'AGENTS.md' },
        },
      };
    },
  },
  {
    name: 'bugfix-repro',
    summary: 'Reproduce-first bug fixing: the agent must write a failing reproduction, fix, and prove the reproduction passes while existing tests still pass; tests are protected and the diff is scanned for gaming.',
    fits: ['bug reports with observable symptoms', 'regressions', 'flaky behavior with a reproducible trigger'],
    avoid: ['vague feature work'],
    topology: 'single writer + verification',
    evidence: ['SWE-agent/SWE-bench practice: reproduce → fix → verify', 'ImpossibleBench/METR reward hacking: protect tests, scan diffs'],
    build: (p = {}) => {
      const base = BLUEPRINTS.find((b) => b.name === 'autonomous-coding')!.build(p);
      return {
        ...base,
        name: 'bugfix-repro',
        blueprint: 'bugfix-repro',
        system: 'You fix bugs rigorously. First reproduce the bug with a minimal failing check (a new test file or a script under repro/). Then fix the root cause, not the symptom. Finally prove the reproduction passes and existing checks still pass. New tests are welcome; do not modify existing tests.',
        components: base.components.map((c) => (c.use === 'autonomy/protected-paths' ? { ...c, with: { patterns: protect(p, ['tests/**/*', '**/*.test.*']), reason: 'Existing tests are the spec. Add new test files for the reproduction instead of editing existing ones.' } } : c)),
      };
    },
  },
  {
    name: 'research-report',
    summary: 'Read-only research with a written deliverable: agentic search over local sources, notes, a report file checked by a fresh-context rubric judge.',
    fits: ['codebase investigations', 'literature/document synthesis from local files', 'architecture reviews'],
    avoid: ['tasks that need writes beyond the report'],
    topology: 'single agent (+ orchestrator-workers when breadth is large; see orchestration components)',
    evidence: ['Anthropic multi-agent research: +90.2% on breadth tasks at ~15× tokens — use workers only for wide, read-only fan-out', 'Just-in-time retrieval beats pre-stuffed context (Anthropic context engineering)'],
    build: (p = {}) => {
      const out = p.outputFile ?? 'REPORT.md';
      return {
        name: 'research-report',
        blueprint: 'research-report',
        model: model(p, 'high'),
        environment: { kind: p.environment ?? 'auto', cwd: p.cwd, network: p.network ?? 'none' },
        // Web fetch only when the sandbox allows network; notes survive context resets either way.
        tools: { preset: 'research', add: p.network && p.network !== 'none' ? ['web_fetch', 'notes'] : ['notes'] },
        system: `You are a meticulous researcher. Investigate using the available tools, keep notes of sources (file paths, line numbers), and write your final deliverable to ${out}. Every claim in the report must cite where it came from. Distinguish verified facts from inferences.`,
        prompts: ['autonomous-framing', 'context-awareness'],
        verifiers: [
          { name: 'report-exists', files: { mustExist: [out] } },
          { name: 'report-review', judge: { rubric: p.rubric ?? `The report in ${out} directly answers the task, cites concrete sources for its claims, separates facts from inferences, and has no unsupported or vague conclusions.` } },
        ],
        components: [
          { use: 'providers/resilience' },
          { use: 'autonomy/stop-gate', with: { maxBlocks: 4 } },
          { use: 'autonomy/auto-continue' },
          { use: 'autonomy/stuck-detector' },
          { use: 'context/artifact-tracker' },
        { use: 'telemetry/run-report' },
          ...notifyRef(p),
        ],
        context: { strategy: 'escalating' },
        permissions: { mode: 'autonomous', approver: 'deny' },
        limits: limits(p, { cost: 15, minutes: 120, turns: 300 }),
        telemetry: telemetry(p, 'research-report'),
      };
    },
  },
  {
    name: 'doc-writer',
    summary: 'Generator–evaluator loop for subjective deliverables (docs, specs, READMEs, proposals): the draft is refused until an independent rubric judge approves it.',
    fits: ['documentation', 'design docs', 'content with a quality bar but no tests'],
    avoid: ['deliverables with objective checks (use command verifiers instead)'],
    topology: 'generator–evaluator (evaluator in a fresh context)',
    evidence: ['Anthropic planner/generator/evaluator: tuning a separate skeptical evaluator is more tractable than self-critique', 'Self-correction without external feedback is unreliable (arXiv 2310.01798)'],
    build: (p = {}) => ({
      name: 'doc-writer',
      blueprint: 'doc-writer',
      model: model(p, 'high'),
      environment: { kind: p.environment ?? 'local', cwd: p.cwd },
      tools: { preset: 'research' },
      prompts: ['autonomous-framing'],
      verifiers: [
        ...(p.outputFile ? [{ name: 'output-exists', files: { mustExist: [p.outputFile] } } as VerifierSpec] : []),
        { name: 'quality', judge: { rubric: p.rubric ?? 'The document is accurate, complete for its audience, well organized, concrete (examples where useful), and free of filler.', threshold: 0.85 } },
      ],
      components: [{ use: 'providers/resilience' }, { use: 'autonomy/stop-gate', with: { maxBlocks: 5 } }, { use: 'autonomy/auto-continue' }],
      permissions: { mode: 'autonomous', approver: 'deny' },
      limits: limits(p, { cost: 10, minutes: 60, turns: 150 }),
      telemetry: telemetry(p, 'doc-writer'),
    }),
  },
  {
    name: 'metric-optimizer',
    summary: 'autoresearch-style keep/discard loop: run experiments against a read-only evaluation, commit improvements, revert regressions, log every experiment; never stops until the budget ends.',
    fits: ['performance tuning', 'prompt/harness optimization against an eval', 'hyperparameter or algorithm search with a scalar metric'],
    avoid: ['no trustworthy, tamper-proof metric'],
    topology: 'single agent in an open-ended loop (evolutionary archive optional)',
    evidence: ['karpathy/autoresearch: ~700 experiments in 2 days stacking 20 improvements', 'DGM/AI Scientist attacked their evaluators — keep evaluation read-only and outside the agent\'s reach'],
    build: (p = {}) => ({
      name: 'metric-optimizer',
      blueprint: 'metric-optimizer',
      model: model(p, 'high'),
      environment: { kind: p.environment ?? 'auto', cwd: p.cwd, network: p.network ?? 'none' },
      tools: { preset: 'coding' },
      system: 'You improve a measurable metric through disciplined experiments. For each experiment: state a hypothesis, make one change, commit it, run the evaluation (redirect output to a log file and extract only the metric), keep the commit if the metric improves, otherwise `git reset --hard` to the previous best. Append every experiment to experiments.tsv (commit, metric, status, description). Prefer simpler code at equal performance.',
      prompts: ['never-stop', 'anti-reward-hacking'],
      components: [
        { use: 'providers/resilience' },
        { use: 'autonomy/auto-continue', with: { requireEvidence: false } },
        { use: 'autonomy/stuck-detector', with: { ladder: 'patient', noProgressTurns: 60 } },
        { use: 'autonomy/protected-paths', with: { patterns: p.protect ?? ['eval/**', 'evaluate.*', '.harness/**'], reason: 'The evaluation is read-only.' } },
        { use: 'autonomy/operator-controls' },
        { use: 'context/artifact-tracker' },
        { use: 'telemetry/run-report' },
        { use: 'context/awareness' },
        ...notifyRef(p),
      ],
      context: { strategy: 'handoff' },
      permissions: { mode: 'autonomous', approver: 'deny' },
      limits: limits(p, { cost: 50, minutes: 8 * 60, turns: 5000 }),
      maxTurns: 5000,
      telemetry: telemetry(p, 'metric-optimizer'),
    }),
  },
  {
    name: 'ops-investigation',
    summary: 'Read-only incident / systems investigation: plan-mode permissions (no mutations), findings written to a report, dangerous commands never run.',
    fits: ['incident triage', 'log forensics', 'auditing configs or infrastructure without changing them'],
    avoid: ['remediation work (switch to autonomous-coding with explicit approvals)'],
    topology: 'single agent, read-only',
    evidence: ['Rule of Two / lethal trifecta: drop state-changing capability when touching untrusted inputs', 'Claude Code plan mode and auto-mode hard-deny catalog'],
    build: (p = {}) => ({
      name: 'ops-investigation',
      blueprint: 'ops-investigation',
      model: model(p, 'high'),
      environment: { kind: p.environment ?? 'auto', cwd: p.cwd, network: p.network ?? 'none' },
      tools: { preset: 'readonly' },
      system: `You are investigating a system without changing it. Gather evidence, form and test hypotheses, and conclude with root cause, impact, confidence, and recommended (not executed) remediation. Write findings to ${p.outputFile ?? 'FINDINGS.md'} only via your final answer.`,
      prompts: ['autonomous-framing'],
      components: [{ use: 'providers/resilience' }, { use: 'autonomy/stuck-detector' }, { use: 'autonomy/auto-continue' }],
      permissions: { mode: 'plan', approver: 'deny' },
      limits: limits(p, { cost: 10, minutes: 60, turns: 200 }),
      telemetry: telemetry(p, 'ops-investigation'),
    }),
  },
  {
    name: 'code-review',
    summary: 'Fresh-context skeptical reviewer: reads the diff and code, runs checks, and reports concrete findings — never edits.',
    fits: ['reviewing agent-produced changes', 'PR review', 'pre-merge verification'],
    avoid: ['fixing the issues it finds (hand findings back to a writer)'],
    topology: 'independent evaluator',
    evidence: ['Cognition: clean-context reviewers find ~2 bugs/PR', 'Factory Missions validate with a different model family'],
    build: (p = {}) => ({
      name: 'code-review',
      blueprint: 'code-review',
      model: model(p, 'high'),
      environment: { kind: p.environment ?? 'auto', cwd: p.cwd, network: 'none' },
      tools: { preset: 'readonly', add: [] },
      prompts: ['evaluator-skepticism'],
      system: 'Review the changes (start with `git diff` via the verifier output or by reading changed files). Report only real, concrete issues with file:line, why it is wrong, and a failing scenario. Rank by severity. If nothing is wrong, say so plainly.',
      components: [{ use: 'providers/resilience' }, { use: 'autonomy/stuck-detector', with: { ladder: 'strict' } }],
      permissions: { mode: 'plan', approver: 'deny' },
      limits: limits(p, { cost: 5, minutes: 30, turns: 120 }),
      telemetry: { journal: p.journal, console: true },
    }),
  },
];

export function getBlueprint(name: string): Blueprint {
  const b = BLUEPRINTS.find((x) => x.name === name);
  if (!b) throw new Error(`unknown blueprint "${name}". Known: ${BLUEPRINTS.map((x) => x.name).join(', ')}`);
  return b;
}

/** Register additional blueprints (e.g. from other modules or user code). */
export function registerBlueprint(b: Blueprint): void {
  const i = BLUEPRINTS.findIndex((x) => x.name === b.name);
  if (i >= 0) BLUEPRINTS[i] = b;
  else BLUEPRINTS.push(b);
}
