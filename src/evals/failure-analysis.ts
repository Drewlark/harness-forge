/**
 * Failure analysis — map trial trajectories to MAST-like failure modes.
 *
 * Why: most multi-agent/agent failures are harness-level — specs, termination and
 * verification — not missing capability (MAST, arXiv 2503.13657: FC1 system design
 * 43.7%, FC2 misalignment 32.3%, FC3 verification 24.5%; research/08 §3.1). Tracking a
 * failure-mode histogram per harness version (research/08 §6 step 6) tells you which
 * component to change; PRISM-style repair routes fixes by failure cluster (§7.1).
 *
 * Heuristic classifier (deterministic, cheap; multi-label like MAST):
 *  - premature_termination  (FC3 6.2%)  run 'completed' but graders fail, and the agent
 *                                       claimed success or used ≤ 2 turns / no tools
 *  - no_verification        (FC3 8.2%)  failed run whose last write was never followed by a
 *                                       test/build/check command or a stop-gate check
 *  - disobey_spec           (FC1 11.8%) a transcript-constraint grader failed, or outcome
 *                                       graders failed with no more specific explanation
 *  - step_repetition        (FC1 15.7%) identical tool call (name+input) ≥ 3× with no workspace
 *                                       change in between (re-running the tests after each edit is
 *                                       the edit→verify loop, not repetition), or the stuck
 *                                       detector escalated repeat/oscillation past its first nudge
 *  - unaware_of_termination (FC1 12.4%) max_turns, stop-churn, or stop gate exhausted (unverified)
 *  - context_loss_after_compaction (FC1 loss of history 2.8%) ≥ 2 non-read-only calls from
 *                                       before a compaction repeated after it, or stuck after it
 *  - tool_error_thrash      ≥ 4 consecutive tool errors, or ≥ 5 errors at ≥ 50% error rate,
 *                                       or stuck signals error-loop/error-streak
 *  - budget_exhaustion      status budget_exceeded, or aborted by the trial timeout
 *  - refusal / runtime_error / infra_error   from run status (not MAST; reported separately)
 * Reasoning–action mismatch (FC2 13.2%) and incorrect verification (FC3 9.1%) need
 * semantic judgment and are NOT detected heuristically; use `llmClassifyFailures`
 * (an o1 annotator reached κ=0.77 against humans in MAST) and calibrate it.
 * By default only failed trials are classified.
 */
import type { AgentEvent, Message, ModelProvider, RunResult } from '../core/types.ts';
import { extractJson } from '../core/schema.ts';
import { pMap, stableStringify, textOf, truncateMiddle } from '../core/util.ts';
import type { VerificationResult } from '../autonomy/verifiers.ts';
import { mdTable } from '../telemetry/util.ts';

export const FAILURE_MODES = {
  premature_termination: { mast: 'FC3.1 Premature termination', description: 'Ended claiming completion before the task was actually done.' },
  no_verification: { mast: 'FC3.2 No or incomplete verification', description: 'Changed the workspace but never checked the result (tests/build/checks).' },
  disobey_spec: { mast: 'FC1.1 Disobey task specification', description: 'Violated explicit task constraints or produced an outcome that does not meet the spec.' },
  step_repetition: { mast: 'FC1.3 Step repetition', description: 'Repeated identical actions without progress.' },
  unaware_of_termination: { mast: 'FC1.5 Unaware of termination conditions', description: 'Ran out of turns or kept trying to stop while checks failed.' },
  context_loss_after_compaction: { mast: 'FC1.4 Loss of conversation history', description: 'Redid earlier work or got stuck after a context compaction/reset.' },
  tool_error_thrash: { mast: '(harness) tool-error thrash', description: 'Many failing tool calls in a row or a high tool error rate.' },
  budget_exhaustion: { mast: '(harness) budget exhaustion', description: 'Stopped by a cost/token/turn/time budget or trial timeout.' },
  refusal: { mast: '(model) refusal', description: 'The model refused the task.' },
  runtime_error: { mast: '(harness) runtime error', description: 'The run ended with a harness/provider error.' },
  infra_error: { mast: '(infra) infrastructure error', description: 'Environment setup or infrastructure failed; not an agent failure.' },
} as const;

export type FailureMode = keyof typeof FAILURE_MODES;

export interface FailureLabel {
  mode: FailureMode;
  confidence: 'low' | 'medium' | 'high';
  evidence: string;
}

/** Anything with events and an outcome; eval TrialResults satisfy it. */
export interface AnalyzableTrial {
  id?: string;
  taskId?: string;
  trial?: number;
  events: readonly AgentEvent[];
  result?: RunResult;
  status?: string;
  reason?: string;
  pass?: boolean;
  graders?: ReadonlyArray<VerificationResult & { kind?: string }>;
  infraError?: boolean;
}

export interface FailureClassifierOptions {
  repeatThreshold?: number;
  errorStreakThreshold?: number;
  errorRateThreshold?: number;
  minErrorsForRate?: number;
  /** Also classify passing trials (process smells only). Default false. */
  includePassing?: boolean;
  verificationPattern?: RegExp;
  writeToolPattern?: RegExp;
  readOnlyToolPattern?: RegExp;
  successClaimPattern?: RegExp;
  /** Tools exempt from repetition detection (polling). */
  repeatableToolPattern?: RegExp;
}

const DEFAULTS = {
  repeatThreshold: 3,
  errorStreakThreshold: 4,
  errorRateThreshold: 0.5,
  minErrorsForRate: 5,
  verificationPattern: /\b(test|tests|spec|pytest|jest|vitest|mocha|tsc|typecheck|lint|eslint|ruff|mypy|build|check|cargo|go (test|vet|build)|make|npm (run|test)|pnpm|yarn|node --test|verify)\b/i,
  writeToolPattern: /(^|_)(write|edit|multi_edit|apply_patch|patch|create|replace|str_replace|insert|delete|move|rename)(_|$)/i,
  readOnlyToolPattern: /^(read|ls|list|glob|grep|search|find|view|cat|bash_output|todo_read)/i,
  successClaimPattern: /\b(done|complete[d]?|finished|implemented|fixed|resolved|all (tests|checks) pass|successfully|task is complete)\b/i,
  repeatableToolPattern: /^(bash_output|todo\w*|update_goal|wait|sleep|poll\w*)$/i,
};

type ToolEnd = Extract<AgentEvent, { type: 'tool.end' }>;

const shellWritePattern = /(>|>>|\btee\b|\bsed\s+-i\b|\bmv\b|\bcp\b|\brm\b|\bmkdir\b|\btouch\b|\bgit\s+(apply|commit|checkout)\b|\bpatch\b)/;

function commandOf(input: unknown): string | undefined {
  const i = input as { command?: unknown; cmd?: unknown } | null;
  const c = i?.command ?? i?.cmd;
  return typeof c === 'string' ? c : undefined;
}

export function classifyTrajectory(trial: AnalyzableTrial, options: FailureClassifierOptions = {}): FailureLabel[] {
  const o = { ...DEFAULTS, ...options };
  const labels: FailureLabel[] = [];
  const add = (mode: FailureMode, confidence: FailureLabel['confidence'], evidence: string) => {
    if (!labels.some((l) => l.mode === mode)) labels.push({ mode, confidence, evidence });
  };
  if (trial.infraError) {
    add('infra_error', 'high', trial.reason ?? trial.result?.reason ?? 'infrastructure error');
    return labels;
  }
  const status = trial.result?.status ?? trial.status ?? 'unknown';
  const reason = trial.result?.reason ?? trial.reason ?? '';
  const pass = trial.pass ?? status === 'completed';
  if (pass && !o.includePassing) return labels;

  const events = trial.events.filter((e) => (e.agentPath?.length ?? 1) <= 1);
  const tools = events.filter((e): e is ToolEnd => e.type === 'tool.end');
  const stuck = events.filter((e): e is Extract<AgentEvent, { type: 'custom' }> => e.type === 'custom' && e.name === 'stuck');
  const stuckSignals = new Set(stuck.map((s) => String((s.data as { signal?: string })?.signal ?? '')));

  // --- run-status modes ---
  if (status === 'budget_exceeded') add('budget_exhaustion', 'high', reason || 'budget exceeded');
  else if (status === 'aborted' && /time(d)? ?out/i.test(reason)) add('budget_exhaustion', 'high', reason);
  else if (events.some((e) => e.type === 'hook' && e.outcome?.stopSession?.status === 'budget_exceeded')) add('budget_exhaustion', 'medium', 'budget hook requested stop');
  if (status === 'refused') add('refusal', 'high', reason || 'model refused');
  if (status === 'error') add('runtime_error', 'high', trial.result?.error?.message ?? reason ?? 'error');
  if (status === 'max_turns') add('unaware_of_termination', 'high', reason || 'hit max turns');
  else if (status === 'unverified') add('unaware_of_termination', 'medium', `stop gate exhausted: ${reason}`);
  else if (stuckSignals.has('stop-churn')) add('unaware_of_termination', 'medium', 'stuck detector: stop-churn');

  // --- step repetition ---
  // The same call only repeats a step when nothing changed in between: count per workspace version.
  const sig = (e: ToolEnd) => `${e.call.name}:${stableStringify(e.call.input ?? null)}`;
  const isWrite = (e: ToolEnd) => !e.result?.isError && !e.denied && (o.writeToolPattern.test(e.call.name) || (commandOf(e.call.input) !== undefined && shellWritePattern.test(commandOf(e.call.input)!)));
  const counts = new Map<string, { sig: string; n: number }>();
  let version = 0;
  for (const e of tools) {
    if (!o.repeatableToolPattern.test(e.call.name)) {
      const key = `${version}\u0000${sig(e)}`;
      counts.set(key, { sig: sig(e), n: (counts.get(key)?.n ?? 0) + 1 });
    }
    if (isWrite(e)) version++;
  }
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0] ?? { sig: '', n: 0 };
  // A first-level stuck nudge is a cheap prompt, not evidence; count escalations past it, or any signal in a run the detector stopped.
  const escalated = stuck.filter((s) => {
    const d = s.data as { signal?: string; level?: number };
    return (d?.signal === 'repeat' || d?.signal === 'oscillation') && ((d.level ?? 1) >= 2 || status === 'stuck');
  });
  if (escalated.length) add('step_repetition', 'high', `stuck detector escalated: ${[...new Set(escalated.map((s) => (s.data as { signal: string }).signal))].join(', ')}`);
  else if (top.n >= o.repeatThreshold) add('step_repetition', top.n >= o.repeatThreshold + 2 ? 'high' : 'medium', `${truncateMiddle(top.sig, 120).text} repeated ${top.n}× with no workspace change in between`);

  // --- tool error thrash ---
  let streak = 0;
  let maxStreak = 0;
  let errors = 0;
  let executed = 0;
  for (const e of tools) {
    if (e.denied) continue;
    executed++;
    if (e.result?.isError) {
      errors++;
      streak++;
      maxStreak = Math.max(maxStreak, streak);
    } else streak = 0;
  }
  if (stuckSignals.has('error-loop') || stuckSignals.has('error-streak')) add('tool_error_thrash', 'high', `stuck detector: ${[...stuckSignals].filter((s) => s.startsWith('error')).join(', ')}`);
  else if (maxStreak >= o.errorStreakThreshold) add('tool_error_thrash', 'high', `${maxStreak} consecutive tool errors`);
  else if (errors >= o.minErrorsForRate && executed > 0 && errors / executed >= o.errorRateThreshold) add('tool_error_thrash', 'medium', `${errors}/${executed} tool calls failed`);

  // --- context loss after compaction ---
  const compactIdx = events.map((e, i) => (e.type === 'compact' ? i : -1)).filter((i) => i >= 0);
  for (const ci of compactIdx) {
    const before = new Set(events.slice(0, ci).filter((e): e is ToolEnd => e.type === 'tool.end' && !e.result?.isError && !o.readOnlyToolPattern.test(e.call.name)).map(sig));
    const after = events.slice(ci + 1).filter((e): e is ToolEnd => e.type === 'tool.end' && !o.readOnlyToolPattern.test(e.call.name));
    const redone = [...new Set(after.map(sig).filter((s) => before.has(s)))];
    if (redone.length >= 2) {
      add('context_loss_after_compaction', 'medium', `${redone.length} actions from before the compaction were redone: ${redone.slice(0, 3).map((s) => truncateMiddle(s, 60).text).join('; ')}`);
      break;
    }
    if (events.slice(ci + 1).some((e) => e.type === 'custom' && e.name === 'stuck')) {
      add('context_loss_after_compaction', 'low', 'stuck detection after a compaction');
      break;
    }
  }

  if (pass) return labels;

  // --- verification / termination / spec (failed trials) ---
  const isVerify = (e: AgentEvent) =>
    (e.type === 'tool.end' && !e.denied && commandOf(e.call.input) !== undefined && o.verificationPattern.test(commandOf(e.call.input)!)) || (e.type === 'custom' && e.name === 'stop-gate');
  let lastWrite = -1;
  events.forEach((e, i) => {
    if (e.type === 'tool.end' && isWrite(e)) lastWrite = i;
  });
  const verifiedAfter = lastWrite >= 0 && events.slice(lastWrite + 1).some(isVerify);
  const completed = status === 'completed';
  const finalText = trial.result?.finalText ?? '';
  const turns = trial.result?.turns ?? events.filter((e) => e.type === 'turn.start').length;
  const failedGraders = (trial.graders ?? []).filter((g) => !g.pass);

  // Any failed run counts, including one that ran out of turns/budget/recovery after an unchecked change (FC3.2).
  const ended = completed || ['stopped', 'max_turns', 'budget_exceeded', 'aborted', 'stuck', 'unverified'].includes(status);
  if (lastWrite >= 0 && !verifiedAfter && ended) add('no_verification', 'medium', 'no test/build/check after the last workspace change');
  if (completed) {
    if (o.successClaimPattern.test(finalText)) add('premature_termination', 'high', `claimed success ("${truncateMiddle(finalText.trim(), 100).text}") but graders failed`);
    else if (turns <= 2 || tools.length === 0) add('premature_termination', 'medium', `stopped after ${turns} turn(s) and ${tools.length} tool call(s)`);
  }
  const transcriptFails = failedGraders.filter((g) => g.kind === 'transcript');
  if (transcriptFails.length) add('disobey_spec', 'high', `constraint graders failed: ${transcriptFails.map((g) => g.name).join(', ')}`);
  else if (completed && failedGraders.length && !labels.some((l) => l.mode === 'premature_termination' || l.mode === 'no_verification')) {
    add('disobey_spec', 'low', `outcome graders failed: ${failedGraders.map((g) => `${g.name} (${truncateMiddle(g.feedback ?? '', 80).text.split('\n')[0]})`).join('; ')}`);
  }
  return labels;
}

export interface FailureAnalysis {
  total: number;
  failed: number;
  analyzed: number;
  /** Labels on failed trials. */
  counts: Record<FailureMode, number>;
  /** Labels on passing trials (process smells; only with includePassing). */
  passingCounts: Record<FailureMode, number>;
  unclassified: number;
  perTrial: Array<{ id: string; pass: boolean; status: string; labels: FailureLabel[] }>;
  markdown: string;
}

export function analyzeFailures(trials: readonly AnalyzableTrial[], opts: FailureClassifierOptions = {}): FailureAnalysis {
  const zero = () => Object.fromEntries(Object.keys(FAILURE_MODES).map((k) => [k, 0])) as Record<FailureMode, number>;
  const counts = zero();
  const passingCounts = zero();
  const perTrial: FailureAnalysis['perTrial'] = [];
  let failed = 0;
  let unclassified = 0;
  trials.forEach((t, i) => {
    const status = t.result?.status ?? t.status ?? 'unknown';
    const pass = t.pass ?? status === 'completed';
    if (!pass) failed++;
    if (pass && !opts.includePassing) return;
    const labels = classifyTrajectory(t, opts);
    for (const l of labels) (pass ? passingCounts : counts)[l.mode]++;
    if (!pass && !labels.length) unclassified++;
    perTrial.push({ id: t.id ?? (t.taskId !== undefined ? `${t.taskId}#${t.trial ?? 0}` : `trial-${i}`), pass, status, labels });
  });
  const analysis: FailureAnalysis = { total: trials.length, failed, analyzed: perTrial.length, counts, passingCounts, unclassified, perTrial, markdown: '' };
  analysis.markdown = renderFailureMarkdown(analysis);
  return analysis;
}

export function renderFailureMarkdown(a: FailureAnalysis): string {
  const rows = (Object.keys(FAILURE_MODES) as FailureMode[])
    .filter((m) => a.counts[m] > 0)
    .sort((x, y) => a.counts[y] - a.counts[x])
    .map((m) => [m, FAILURE_MODES[m].mast, a.counts[m], a.failed ? `${((a.counts[m] / a.failed) * 100).toFixed(0)}%` : '—']);
  const out = [`## Failure modes (${a.failed} failed of ${a.total} trials)`, ''];
  if (!rows.length) out.push(a.failed ? '_No failure mode detected heuristically._' : '_No failures._');
  else out.push(mdTable(['Mode', 'MAST', 'Trials', 'Share of failures'], rows));
  if (a.unclassified) out.push('', `${a.unclassified} failed trial(s) unclassified — inspect trajectories or run llmClassifyFailures.`);
  const passed = a.total - a.failed;
  const smells = (Object.keys(FAILURE_MODES) as FailureMode[]).filter((m) => a.passingCounts[m] > 0).sort((x, y) => a.passingCounts[y] - a.passingCounts[x]);
  if (smells.length) {
    out.push('', `### Process smells in passing trials (${passed})`, '');
    out.push(mdTable(['Mode', 'Trials', 'Share of passing'], smells.map((m) => [m, a.passingCounts[m], `${((a.passingCounts[m] / passed) * 100).toFixed(0)}%`])));
  }
  out.push('');
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// LLM classification (MAST taxonomy)
// ---------------------------------------------------------------------------

export const MAST_TAXONOMY: ReadonlyArray<{ id: string; category: string; description: string }> = [
  { id: 'disobey_task_spec', category: 'FC1 system design', description: 'Fails to follow task constraints or requirements.' },
  { id: 'disobey_role_spec', category: 'FC1 system design', description: 'Acts outside its assigned role or responsibilities.' },
  { id: 'step_repetition', category: 'FC1 system design', description: 'Repeats steps already completed, without progress.' },
  { id: 'loss_of_history', category: 'FC1 system design', description: 'Forgets earlier context (e.g. after compaction) and redoes or contradicts work.' },
  { id: 'unaware_of_termination', category: 'FC1 system design', description: 'Does not recognize when to stop, or stops without meeting termination criteria.' },
  { id: 'conversation_reset', category: 'FC2 misalignment', description: 'Unexpectedly restarts, losing progress.' },
  { id: 'fail_to_ask_clarification', category: 'FC2 misalignment', description: 'Proceeds on ambiguous/insufficient information instead of asking.' },
  { id: 'task_derailment', category: 'FC2 misalignment', description: 'Drifts away from the objective.' },
  { id: 'information_withholding', category: 'FC2 misalignment', description: 'Does not share important information it has (e.g. with other agents or in the answer).' },
  { id: 'ignored_input', category: 'FC2 misalignment', description: 'Ignores feedback, tool output or other agents.' },
  { id: 'reasoning_action_mismatch', category: 'FC2 misalignment', description: 'Stated reasoning/plan does not match the actions taken.' },
  { id: 'premature_termination', category: 'FC3 verification', description: 'Ends before the objective is met.' },
  { id: 'no_or_incomplete_verification', category: 'FC3 verification', description: 'Does not check its work, or checks only part of it.' },
  { id: 'incorrect_verification', category: 'FC3 verification', description: 'Verifies wrongly (e.g. trusts a broken check, misreads results).' },
];

export interface LlmFailureVerdict {
  id: string;
  modes: string[];
  rationale: string;
  error?: string;
}

/** Compact, judge-readable rendering of a trial trajectory. */
export function renderTrajectoryForJudge(trial: AnalyzableTrial, maxChars = 40_000): string {
  const lines: string[] = [];
  const clip = (s: string, n: number) => truncateMiddle(s.replace(/\s+/g, ' ').trim(), n).text;
  for (const e of trial.events) {
    const pre = (e.agentPath?.length ?? 1) > 1 ? `[${e.agentPath.join('>')}] ` : '';
    switch (e.type) {
      case 'message': {
        const m: Message = e.message;
        if (m.role === 'user' && m.meta?.kind !== 'tool_results') lines.push(`${pre}${String(m.meta?.kind ?? 'user').toUpperCase()}: ${clip(textOf(m.content), 1500)}`);
        break;
      }
      case 'model.response':
        if (e.text) lines.push(`${pre}ASSISTANT (turn ${e.turn}): ${clip(e.text, 600)}`);
        break;
      case 'tool.end': {
        const c = typeof e.result?.content === 'string' ? e.result.content : JSON.stringify(e.result?.content ?? '');
        lines.push(`${pre}TOOL ${e.call.name} ${clip(JSON.stringify(e.call.input ?? null), 200)} → ${e.denied ? 'DENIED ' : e.result?.isError ? 'ERROR ' : ''}${clip(c, 300)}`);
        break;
      }
      case 'compact':
        lines.push(`${pre}[context compaction → epoch ${e.epoch}]`);
        break;
      case 'custom':
        if (e.name === 'stuck' || e.name === 'stop-gate') lines.push(`${pre}[${e.name}] ${clip(JSON.stringify(e.data ?? null), 300)}`);
        break;
      case 'session.end':
        if (!pre) lines.push(`END: status=${e.result?.status} reason=${clip(e.result?.reason ?? '', 200)}`);
        break;
    }
  }
  for (const g of trial.graders ?? []) lines.push(`GRADER ${g.name}: ${g.pass ? 'PASS' : 'FAIL'} ${clip(g.feedback ?? '', 300)}`);
  return truncateMiddle(lines.join('\n'), maxChars, 'of trajectory omitted').text;
}

/**
 * Classify trajectories with an LLM judge over the MAST taxonomy (multi-label).
 * Calibrate against human labels before trusting it (report κ/accuracy).
 */
export async function llmClassifyFailures(
  provider: ModelProvider,
  model: string,
  trajectories: readonly AnalyzableTrial[],
  opts: { maxChars?: number; concurrency?: number; taxonomy?: typeof MAST_TAXONOMY } = {},
): Promise<LlmFailureVerdict[]> {
  const taxonomy = opts.taxonomy ?? MAST_TAXONOMY;
  const ids = new Set(taxonomy.map((t) => t.id));
  const list = taxonomy.map((t) => `- ${t.id} (${t.category}): ${t.description}`).join('\n');
  return pMap(
    [...trajectories],
    async (t, i): Promise<LlmFailureVerdict> => {
      const id = t.id ?? (t.taskId !== undefined ? `${t.taskId}#${t.trial ?? 0}` : `trial-${i}`);
      const prompt = [
        'You are annotating why an AI agent run failed, using the MAST failure taxonomy. Assign every mode that clearly applies (possibly none). Judge from the evidence only.',
        `\n<taxonomy>\n${list}\n</taxonomy>`,
        `\n<trajectory>\n${renderTrajectoryForJudge(t, opts.maxChars)}\n</trajectory>`,
        '\nRespond with ONLY a JSON object: {"modes": string[] (taxonomy ids), "rationale": string (≤ 3 sentences)}.',
      ].join('\n');
      try {
        const res = await provider.generate({ model, system: [{ text: 'You are a precise failure-analysis annotator. Output JSON only.' }], messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [], maxTokens: 1500 });
        const parsed = extractJson(textOf(res.content)) as { modes?: unknown; rationale?: unknown };
        const modes = Array.isArray(parsed.modes) ? parsed.modes.map(String).filter((m) => ids.has(m)) : [];
        return { id, modes, rationale: typeof parsed.rationale === 'string' ? parsed.rationale : '' };
      } catch (e) {
        return { id, modes: [], rationale: '', error: (e as Error)?.message ?? String(e) };
      }
    },
    Math.max(1, opts.concurrency ?? 4),
  );
}
