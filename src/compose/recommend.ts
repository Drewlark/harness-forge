/**
 * recommendHarness — map a task description (+ optional hints) to a blueprint
 * and concrete customizations, with the reasoning spelled out.
 *
 * Heuristic by design: it produces a *hypothesis* to validate (research/08 §4.3:
 * "the selector's output is a hypothesis to test, not a verdict"). The
 * harness-forge skill uses this as a first pass and then refines with the
 * component catalog; `hforge recommend` prints it.
 *
 * Precedence: metric-optimizer > overnight-backlog > code-review > ops-investigation >
 * doc-writer > research-report > bugfix-repro > autonomous-coding. The two read-only
 * blueprints (doc-writer, research-report) are skipped when the task asks for code
 * changes, unless `hints.readOnly` is set: a harness that cannot write cannot finish
 * a task that needs edits.
 */
import type { BlueprintParams } from './blueprints.ts';
import { getBlueprint } from './blueprints.ts';
import type { HarnessSpec, SpecPatch } from './spec.ts';
import { mergeSpec } from './spec.ts';

export interface TaskHints {
  /** Can completion be checked by commands (tests/build/lint)? */
  verifyCommands?: string[];
  /** Is the output subjective (docs, design, prose)? */
  subjective?: boolean;
  /** Expected duration in minutes. */
  expectedMinutes?: number;
  /** Must the agent avoid modifying anything? */
  readOnly?: boolean;
  /** Is there a backlog / plan file of many items? */
  planFile?: string;
  /** Scalar metric to optimize (command printing it). */
  metricCommand?: string;
  /** Actions are risky/irreversible (prod systems, external side effects). */
  highRisk?: boolean;
  /** Will anyone be around to answer questions? */
  humanAvailable?: boolean;
  /** Processes untrusted content (web, emails, third-party issues). */
  untrustedInputs?: boolean;
  /** Work is wide and parallelizable (many independent sources/files). */
  parallelizable?: boolean;
}

export interface Recommendation {
  blueprint: string;
  params: BlueprintParams;
  patches: Array<{ why: string; patch: SpecPatch }>;
  rationale: string[];
  alternatives: Array<{ blueprint: string; when: string }>;
  warnings: string[];
}

const has = (text: string, ...words: string[]) => words.some((w) => new RegExp(`\\b${w}`, 'i').test(text));

export function recommendHarness(task: string, hints: TaskHints = {}, params: BlueprintParams = {}): Recommendation {
  const rationale: string[] = [];
  const warnings: string[] = [];
  const patches: Recommendation['patches'] = [];
  const alternatives: Recommendation['alternatives'] = [];
  let blueprint = 'autonomous-coding';

  const bugLike = has(task, 'bug', 'fix', 'crash', 'regression', 'broken', 'error', 'failing', 'flaky');
  const reviewLike = has(task, 'review', 'audit') && !has(task, 'implement', 'fix');
  const researchLike = has(task, 'research', 'investigate', 'analy[sz]e', 'explain', 'understand', 'survey', 'compare', 'report', 'summari[sz]e', 'find out');
  const docLike = has(task, 'document', 'docs', 'readme', 'write-up', 'proposal', 'design doc', 'blog', 'guide', 'tutorial');
  // Explicit code-change intent. Research verbs ("analyze", "understand", "explain", "compare", "report")
  // routinely appear inside coding tasks ("analyze the crash and fix it"); when the task also asks for a
  // change, the read-only research/doc blueprints must not win over the coding ones.
  const codeLike = has(
    task,
    'implement', 'fix', 'refactor', 'migrat', 'rewrite', 'patch', 'debug', 'integrate', 'wire up', 'replace', 'rename', 'remove', 'delete', 'convert', 'upgrade',
    'make .* (pass|green|work)', 'get .* passing',
    'add (a |an |the |new |some )?(\\S+ ){0,3}(feature|endpoint|command|subcommand|flag|option|test|route|handler|method|function|class|module|migration|column|field|hook|tool|support)',
    'build (a |an |the |out )?(\\S+ ){0,3}(feature|service|api|cli|app|tool|module|library|package)',
    'create (a |an |the |new )?(\\S+ ){0,3}(feature|service|api|cli|app|tool|module|library|package|function|class|component)',
  );
  const wantsChanges = codeLike && !hints.readOnly;
  const opsLike = has(task, 'incident', 'outage', 'logs', 'triage', 'production', 'prod ', 'root cause');
  const optimizeLike = !!hints.metricCommand || has(task, 'optimi[sz]e', 'speed up', 'improve (the )?(score|metric|accuracy|latency|performance)', 'benchmark');
  // "Overnight" or "all handlers" describe duration/scope, not decomposability — only explicit backlogs/plans do.
  const backlogLike = !!hints.planFile || has(task, 'backlog', 'all (the )?(open )?(items|tasks|issues|tickets)', 'checklist', 'plan\\.md', 'todo list');

  if (hints.metricCommand || optimizeLike) {
    blueprint = 'metric-optimizer';
    rationale.push('A scalar metric defines progress, so an open-ended keep/discard experiment loop fits (autoresearch pattern).');
    if (!hints.metricCommand) warnings.push('Provide the metric command and make the evaluation read-only (protect it) before running unattended.');
  } else if (backlogLike) {
    blueprint = 'overnight-backlog';
    rationale.push('Work spans many independently verifiable items: fresh-context episodes driven by a plan file keep state on disk and bound error propagation.');
    if (!hints.planFile) warnings.push('Create PLAN.md with "- [ ] item" lines (one verifiable unit each) and a SPEC.md before starting.');
  } else if (reviewLike) {
    blueprint = 'code-review';
    rationale.push('Review should be done by an independent, read-only evaluator in a fresh context.');
  } else if (opsLike || (hints.readOnly && !researchLike)) {
    blueprint = 'ops-investigation';
    rationale.push('Investigation without changes: read-only tools and plan-mode permissions remove the state-changing capability entirely.');
  } else if ((docLike && !wantsChanges) || hints.subjective) {
    blueprint = 'doc-writer';
    rationale.push('Quality is subjective, so completion is gated by an independent rubric judge (generator–evaluator).');
  } else if ((researchLike && !wantsChanges) || hints.readOnly) {
    blueprint = 'research-report';
    rationale.push('Read-heavy synthesis task with a written deliverable; a fresh-context judge checks the report against a rubric.');
    if (codeLike && hints.readOnly) warnings.push('The task asks for code changes but readOnly is set; the harness will only produce a report.');
  } else if (bugLike) {
    blueprint = 'bugfix-repro';
    rationale.push('Bug fix: reproduce first, fix root cause, prove the reproduction passes; existing tests are protected.');
  } else {
    rationale.push('Default for implementation work: a single writer with harness-verified completion (multi-agent hurts coupled sequential work).');
    if (researchLike || docLike) rationale.push('The task also asks for analysis or explanation, but it requires code changes, so the coding blueprint applies; the explanation is part of the deliverable, not a separate report.');
  }

  const p: BlueprintParams = { ...params };
  if (hints.verifyCommands?.length) {
    p.verify = hints.verifyCommands;
    rationale.push(`Completion is verified by running: ${hints.verifyCommands.join(' && ')}.`);
  } else if (['autonomous-coding', 'bugfix-repro', 'overnight-backlog'].includes(blueprint)) {
    warnings.push('No verification commands given — the harness can only trust the agent\'s claims. Add tests/typecheck/build commands, or a rubric for an LLM judge.');
    if (!p.rubric) p.rubric = `The task "${task.slice(0, 200)}" is fully and correctly implemented, with no stubs, TODOs, or weakened checks.`;
  }
  if (hints.metricCommand) p.verify = [hints.metricCommand];
  if (hints.planFile) p.planFile = hints.planFile;

  // Patches merge into the blueprint's permissions; a read-only (plan-mode) blueprint stays in plan mode.
  const basePermissions = getBlueprint(blueprint).build(p).permissions;
  if (hints.humanAvailable) {
    if (basePermissions?.mode !== 'plan') patches.push({ why: 'A human can answer questions, so route "ask" decisions and clarifying questions to them.', patch: { permissions: { mode: 'interactive' } } });
  } else {
    rationale.push('No human in the loop: auto-continue nudges, deny-and-continue approvals, and explicit blocked/impossible exits replace human nudges.');
  }
  if (hints.highRisk) {
    patches.push({ why: 'High-risk actions: use a reasoning-blind model approver for "ask" decisions and a sandbox with network off.', patch: { permissions: basePermissions ? { approver: 'model' } : { mode: 'autonomous', approver: 'model' }, environment: { kind: 'auto', network: 'none' } } });
    warnings.push('For irreversible external actions, prefer defer-and-notify (human approval later) over any automatic approval.');
  }
  if (hints.untrustedInputs) {
    patches.push({ why: 'Untrusted inputs + tools with side effects = prompt-injection risk (lethal trifecta / Rule of Two). Add the rule-of-two gate and secret redaction.', patch: { components: [{ use: 'guardrails/rule-of-two' }, { use: 'guardrails/secrets' }] } });
  }
  if (hints.parallelizable && ['research-report'].includes(blueprint)) {
    patches.push({ why: 'Wide read-only work parallelizes: give the lead a read-only subagent tool (orchestrator–workers).', patch: { components: [{ use: 'orchestration/subagents', with: { preset: 'readonly-explorers' } }] } });
    rationale.push('Breadth-first research benefits from read-only workers (+90.2% in Anthropic\'s research system, ~15× tokens).');
  }
  if ((hints.expectedMinutes ?? 0) > 45 && blueprint !== 'overnight-backlog') {
    patches.push({ why: 'Long run: add a semantic loop judge on the utility model.', patch: { components: [{ use: 'autonomy/loop-judge' }] } });
  }
  if ((hints.expectedMinutes ?? 0) > 240 && blueprint !== 'overnight-backlog') {
    // Long wall-clock alone doesn't make work a backlog: coupled changes stay single-session with handoff resets.
    patches.push({ why: 'Multi-hour single-session run: raise limits and use handoff resets so the agent restarts from notes instead of drifting through repeated compactions.', patch: { limits: { maxWallClockMinutes: hints.expectedMinutes }, context: { strategy: 'escalating', with: { resetAfterCompactions: 1 } } } });
    alternatives.push({ blueprint: 'overnight-backlog', when: 'if the work splits into many independently verifiable items (one per episode)' });
  }

  alternatives.push({ blueprint: 'minimal', when: 'as an A/B baseline — if it scores the same, drop the extra components' });
  if (blueprint === 'autonomous-coding') alternatives.push({ blueprint: 'overnight-backlog', when: 'if the work splits into many independently verifiable items' });
  if (blueprint === 'research-report') alternatives.push({ blueprint: 'doc-writer', when: 'if the deliverable is prose quality rather than findings' });

  const seen = new Set<string>();
  const uniqueAlternatives = alternatives.filter((a) => (seen.has(a.blueprint) ? false : (seen.add(a.blueprint), true)));
  return { blueprint, params: p, patches, rationale, alternatives: uniqueAlternatives, warnings };
}

/** Materialize a recommendation into a concrete spec. */
export function specFromRecommendation(rec: Recommendation): HarnessSpec {
  let spec = getBlueprint(rec.blueprint).build(rec.params);
  for (const { patch } of rec.patches) spec = mergeSpec(spec, patch);
  return spec;
}
