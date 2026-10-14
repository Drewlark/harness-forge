/**
 * Topology selector: task profile (P1–P12) → recommended orchestration shape.
 *
 * Implements research/08 §4.1 (profile), §4.2 (matrix) and §4.3 (decision
 * procedure). The default is ONE agent with a strong harness:
 *  - Once the single agent scores ≥45%, coordination has negative returns, and
 *    every multi-agent variant lost 39–70% on sequential planning (arXiv
 *    2512.08296).
 *  - Budget-matched single agents match or beat multi-agent systems on
 *    reasoning (arXiv 2604.02460, OneFlow 2601.12307).
 * Multi-agent is recommended only for structure that has evidence behind it:
 *  - wide read-only work: +90.2% (Anthropic research system), +80.8%
 *    centralized (2512.08296);
 *  - verifiable output with an oracle gap: best-of-N (Claude 4 72.5→79.4%);
 *  - corpora larger than the context window: map-reduce (Chain-of-Agents);
 *  - separable writes with dense tests: isolated worktree workers (Cursor).
 *
 * The scaling study's own rule set picks the best architecture for 87% of
 * held-out configurations. Treat the output as a hypothesis: run it against
 * the single agent at matched cost on paired tasks and keep it only if the CI
 * excludes 0.
 *
 * `profileTask` fills fields from explicit hints first, then keyword
 * heuristics, then conservative defaults, and records the provenance of each
 * field. `llmProfileTask` asks a model to fill the profile; hints still win.
 */
import { extractJson } from '../core/schema.ts';
import type { ModelProvider } from '../core/types.ts';
import { textOf } from '../core/util.ts';

export type Level = 'low' | 'medium' | 'high';
export type ProfileSource = 'hint' | 'llm' | 'heuristic' | 'default';

export interface TaskProfile {
  /** P1 0..1: can subtasks run without reading each other's outputs? */
  decomposability: number;
  /** P2: do subtasks mutate shared state? */
  writes: 'read' | 'write' | 'mixed';
  /** P2 detail: writes split into disjoint ownership (files/modules/services). */
  separableWrites: boolean;
  /** P3 0..1: fidelity of a programmatic oracle (tests, compiler, checker); 0 = none. */
  verifierFidelity: number;
  /** P3 detail: dense automated tests usable as a merge gate. */
  denseTests: boolean;
  /** P4: pass@k − pass@1 on a pilot (fraction). Undefined = unmeasured. */
  oracleGap?: number;
  /** P5: tuned single-agent pass@1 (fraction). Undefined = unmeasured. */
  baseline?: number;
  /** P6: material the task needs ÷ usable context. */
  contextRatio: number;
  /** P7: must outputs share implicit decisions (style, architecture, voice)? */
  consistencyNeed: Level;
  /** P8: expected number of context windows the task spans. */
  horizonWindows: number;
  /** P9: distinct tools. */
  toolCount: number;
  /** P10: irreversible / externally visible actions. */
  risk: Level;
  /** P11: wall-clock SLO (seconds) and $ budget. */
  latencySloS?: number;
  budgetUsd?: number;
  costPerTrialUsd?: number;
  /** P12: quality judged by rubric/preference rather than pass/fail. */
  subjective: boolean;
  /** Matrix rows beyond P1–P12. */
  sequentialPlanning: boolean;
  unclearRootCause: boolean;
  ideation: boolean;
  requestMix: boolean;
  sources: Partial<Record<ProfileField, ProfileSource>>;
}

export type ProfileField = Exclude<keyof TaskProfile, 'sources'>;
export type ProfileHints = Partial<Omit<TaskProfile, 'sources'>> & {
  /** Used with contextWindow to derive contextRatio. */
  contextTokens?: number;
  contextWindow?: number;
};

const RX = {
  read: /\b(research|investigat\w*|find|search\w*|survey|analy[sz]\w*|summari[sz]\w*|review\w*|audit\w*|explor\w*|compare|look up|gather|collect|triage|classif\w*|extract\w*|report on|due diligence|literature)\b/,
  write: /\b(implement\w*|fix\w*|refactor\w*|build\w*|creat\w* (?:a|an|the)? ?(?:app|service|file|feature|function|module|api|component)|edit\w*|modif\w*|migrat\w*|add (?:a |an )?(?:feature|endpoint|test)|deploy\w*|port(?:ing)? |rewrit\w*|write (?:code|tests?|a (?:function|script|module|parser|compiler))|patch\w*|commit)\b/,
  breadth: /\b(each|every|all (?:of )?the|for all|across|in parallel|independent(?:ly)?|multiple|several|many|list of|wide|breadth|\d{2,}\s+(?:\w+\s+){0,2}(?:companies|niches|files|documents|papers|repos|repositories|sources|products|vendors|entities|items|pages|sites|competitors|markets|countries))\b/,
  sequential: /\b(step[- ]by[- ]step|then|after that|sequen\w*|depends on|in order|tightly coupled|coupled)\b/,
  planning: /\b(plan(?:ning)? (?:a|an|the)|schedul\w*|itinerar\w*|constraint\w*|puzzle|sudoku|crafting|timetabl\w*|logistics|allocat\w*)\b/,
  tests: /\b(tests?|test suite|unit tests?|ci|compil\w*|type ?check\w*|typecheck\w*|lint\w*|benchmark\w*|checker|validator|reference (?:answer|solution|output)|golden|verif(?:y|iable))\b/,
  denseTests: /\b(test suite|comprehensive tests|dense tests|full(?:y)? tested|test coverage|ci pipeline|regression suite)\b/,
  rubric: /\b(rubric|judge|grader|quality bar)\b/,
  separable: /\b(separate (?:modules|files|services|packages|components)|independent (?:modules|files|services|packages|components)|frontend and backend|per[- ](?:file|module|package|service)|each (?:module|file|package|service|component)|disjoint)\b/,
  corpus: /\b(entire (?:corpus|codebase|archive|repository|monorepo)|all (?:the |of the )?(?:documents|papers|files|transcripts|emails|tickets|contracts|logs)|corpus|thousands of|hundreds of|\d{3,}\s+(?:\w+\s+)?(?:documents|pages|files|papers|tickets|emails|rows|records|contracts|transcripts))\b/,
  consistency: /\b(consisten\w*|architectur\w*|style guide|coheren\w*|same voice|design system|api design|refactor\w*|cohesive|shared conventions)\b/,
  horizon: /\b(from scratch|multi-?day|overnight|long-running|hours|entire app|full app|complete application|end-to-end system|week|large migration|rewrite the)\b/,
  riskHigh: /\b(production|prod|live system|payments?|billing|money|transfer|irreversibl\w*|customer data|send (?:emails?|messages?)|financial|medical|legal|credentials|drop (?:table|database)|delete (?:data|records|users|accounts))\b/,
  riskMedium: /\b(deploy\w*|staging|database|external api|publish\w*|migration)\b/,
  subjective: /\b(design|ui|ux|polish\w*|beautiful|aesthetic\w*|creative|essay|story|marketing|copy(?:writing)?|tone|brand\w*|landing page|presentation|slides|readab\w*|elegant|engaging|delightful)\b/,
  debugging: /\b(root cause|flaky|intermittent\w*|why (?:does|is|do|did)|debug\w*|diagnos\w*|mysterious|sporadic|heisenbug)\b/,
  ideation: /\b(brainstorm\w*|ideas?|hypothes[ie]s|alternatives|names? for|concepts|proposals?|options for)\b/,
  requestMix: /\b(triage|incoming (?:requests|tickets|emails)|support (?:tickets|requests|queue|inbox)|route (?:requests|queries|tickets)|mixed requests|request stream|helpdesk)\b/,
};

const count = (re: RegExp, text: string) => (text.match(new RegExp(re.source, 'g')) ?? []).length;

/** Build a TaskProfile from a description plus explicit hints (hints always win). */
export function profileTask(description: string, hints: ProfileHints = {}): TaskProfile {
  const t = description.toLowerCase();
  const sources: TaskProfile['sources'] = {};
  function pick<K extends ProfileField>(field: K, heuristic: TaskProfile[K] | undefined, fallback: TaskProfile[K]): TaskProfile[K] {
    if (hints[field] !== undefined) {
      sources[field] = 'hint';
      return hints[field] as TaskProfile[K];
    }
    if (heuristic !== undefined) {
      sources[field] = 'heuristic';
      return heuristic;
    }
    sources[field] = 'default';
    return fallback;
  }

  const isRead = RX.read.test(t);
  const isWrite = RX.write.test(t);
  const writes = pick('writes', isRead && isWrite ? 'mixed' : isWrite ? 'write' : isRead ? 'read' : undefined, 'mixed');

  const breadth = count(RX.breadth, t);
  const seq = count(RX.sequential, t);
  const decomposability = pick('decomposability', breadth || seq ? Math.max(0.1, Math.min(0.9, 0.5 + 0.2 * breadth - 0.2 * seq)) : undefined, 0.3);

  const hasTests = RX.tests.test(t);
  const verifierFidelity = pick('verifierFidelity', hasTests ? 0.8 : RX.rubric.test(t) ? 0.4 : undefined, 0);
  const denseTests = pick('denseTests', RX.denseTests.test(t) ? true : undefined, false);
  const separableWrites = pick('separableWrites', RX.separable.test(t) ? true : undefined, false);

  let contextHeuristic: number | undefined = RX.corpus.test(t) ? 3 : undefined;
  if (hints.contextTokens && hints.contextWindow) contextHeuristic = hints.contextTokens / hints.contextWindow;
  const contextRatio = pick('contextRatio', contextHeuristic, 0.3);
  if (hints.contextTokens && hints.contextWindow && hints.contextRatio === undefined) sources.contextRatio = 'hint';

  const consistencyNeed = pick('consistencyNeed', RX.consistency.test(t) ? 'high' : writes === 'write' || writes === 'mixed' ? 'medium' : writes === 'read' ? 'low' : undefined, 'medium');
  const horizonWindows = pick('horizonWindows', RX.horizon.test(t) ? 3 : undefined, 0.5);
  const toolCount = pick('toolCount', undefined, 5);
  const risk = pick('risk', RX.riskHigh.test(t) ? 'high' : RX.riskMedium.test(t) ? 'medium' : undefined, 'low');
  const subjective = pick('subjective', RX.subjective.test(t) ? true : undefined, false);
  const sequentialPlanning = pick('sequentialPlanning', RX.planning.test(t) ? true : undefined, false);
  const unclearRootCause = pick('unclearRootCause', RX.debugging.test(t) ? true : undefined, false);
  const ideation = pick('ideation', RX.ideation.test(t) && !hasTests ? true : undefined, false);
  const requestMix = pick('requestMix', RX.requestMix.test(t) ? true : undefined, false);

  const profile: TaskProfile = {
    decomposability,
    writes,
    separableWrites,
    verifierFidelity,
    denseTests,
    contextRatio,
    consistencyNeed,
    horizonWindows,
    toolCount,
    risk,
    subjective,
    sequentialPlanning,
    unclearRootCause,
    ideation,
    requestMix,
    sources,
  };
  for (const f of ['oracleGap', 'baseline', 'latencySloS', 'budgetUsd', 'costPerTrialUsd'] as const) {
    if (hints[f] !== undefined) {
      profile[f] = hints[f];
      sources[f] = 'hint';
    }
  }
  return profile;
}

export type TopologyName =
  | 'single-agent'
  | 'single-writer-verifier'
  | 'single-writer-reviewers'
  | 'best-of-n'
  | 'orchestrator-workers'
  | 'map-reduce'
  | 'worktree-workers'
  | 'generator-evaluator'
  | 'tournament'
  | 'competing-hypotheses'
  | 'router';

export type WrapperName = 'verification-middleware' | 'verifier-gate' | 'human-gate' | 'generator-evaluator' | 'relay' | 'tool-search' | 'hierarchical-planner' | 'merge-gate';

export interface TopologyRecommendation {
  topology: TopologyName;
  /** Why, with evidence citations, in decision order. */
  rationale: string[];
  /** Shapes to avoid for this profile, with evidence. */
  avoid: string[];
  wrappers: WrapperName[];
  /** Suggested parameters for the chosen topology (n, maxWorkers, …). */
  params: Record<string, unknown>;
  /** The mandatory validation step. */
  validate: string;
}

/** Apply the research/08 §4.3 decision procedure. */
export function selectTopology(p: TaskProfile): TopologyRecommendation {
  const rationale: string[] = [];
  const avoid: string[] = [];
  const wrappers: WrapperName[] = [];
  const params: Record<string, unknown> = {};
  const addWrapper = (w: WrapperName) => wrappers.includes(w) || wrappers.push(w);
  const addAvoid = (a: string) => avoid.includes(a) || avoid.push(a);

  const isWrite = p.writes !== 'read';
  const highRisk = p.risk === 'high';
  const p1High = p.decomposability >= 0.6;
  const baselineKnown = p.baseline !== undefined;
  const baselineOk = baselineKnown && p.baseline! >= 0.45;
  let topology: TopologyName = 'single-agent';
  rationale.push('Default: one agent with a strong harness; most multi-agent wins come from extra compute (arXiv 2604.02460, OneFlow 2601.12307).');

  // P10 — high risk: single writer + verifier gate; nothing that repeats or parallelizes irreversible actions.
  if (highRisk) {
    topology = 'single-writer-verifier';
    addWrapper('verifier-gate');
    addWrapper('human-gate');
    rationale.push('P10 high risk: a single writer with an independent verifier and a human/policy gate (plan-then-approve). Independent agents without a verifier amplify errors 17.2× vs 4.4× centralized (arXiv 2512.08296).');
    addAvoid('independent multi-agent systems and autonomous swarms on irreversible actions (17.2× error amplification, arXiv 2512.08296)');
  }

  // P3 + P4 — verifiable output with an oracle gap: best-of-N. This is independent sampling, not coordination.
  const verifiable = p.verifierFidelity >= 0.7;
  const gap = p.oracleGap;
  let bestOfNFits = false;
  if (verifiable && gap !== undefined && gap >= 0.1) {
    if (highRisk) rationale.push('Verifiable with an oracle gap, but high risk: externally visible actions cannot be sampled N times, so no best-of-N.');
    else bestOfNFits = true;
  } else if (verifiable && gap !== undefined && gap < 0.05) {
    rationale.push(`P4 oracle gap ${(gap * 100).toFixed(0)}pp is small: candidate pools are near-identical, so spend budget on model/effort instead (GPQA-Diamond had only 3.03% recoverable mass, arXiv 2607.17531).`);
    addAvoid('sampling ensembles / best-of-N (small oracle gap, arXiv 2607.17531)');
  } else if (verifiable && gap === undefined) {
    rationale.push('P3 a programmatic oracle exists but P4 is unmeasured: run pass@5 vs pass@1 on 20–50 pilot tasks. Best-of-N pays off when the gap is ≥~10pp (research/08 §4.3).');
  }

  // Strict sequential planning / high baseline with low decomposability: single agent, no multi-agent overrides.
  let locked = false;
  if (p.sequentialPlanning) {
    locked = true;
    rationale.push('Strict sequential constraint satisfaction: every multi-agent variant lost 39–70% on PlanCraft (arXiv 2512.08296). Single agent; tree search only if actions are reversible.');
    addAvoid('parallel/hybrid multi-agent on sequential planning (−39% to −70%, arXiv 2512.08296)');
  } else if (baselineOk && !p1High) {
    locked = true;
    rationale.push(`P5 single-agent baseline ${(p.baseline! * 100).toFixed(0)}% ≥ 45% with low decomposability: coordination has negative returns past ~45% (arXiv 2512.08296).`);
    addAvoid('adding coordination on top of a ≥45% single-agent baseline (arXiv 2512.08296)');
  }

  if (bestOfNFits) {
    topology = 'best-of-n';
    const n = p.budgetUsd && p.costPerTrialUsd ? Math.max(2, Math.min(8, Math.floor(p.budgetUsd / p.costPerTrialUsd))) : 4;
    Object.assign(params, { n, select: 'verifier', envFork: true, tieBreak: 'pairwise-judge' });
    rationale.push(`P3 verifier fidelity ${p.verifierFidelity.toFixed(2)} and P4 oracle gap ${(gap! * 100).toFixed(0)}pp: best-of-N (n=${n}) with verifier selection in isolated forks. Claude Opus 4 went 72.5→79.4% on SWE-bench Verified; codex-1 went 72.1→83.8% at 8 attempts.`);
    addAvoid('debate as a selection mechanism (≈ majority voting, arXiv 2508.17536)');
  }

  if (!locked) {
    // P1 high + read-only: orchestrator–workers.
    if (p1High && p.writes === 'read') {
      topology = 'orchestrator-workers';
      const maxWorkers = p.decomposability >= 0.85 ? 8 : 4;
      Object.assign(params, { maxWorkers, lead: 'strong model', workers: 'cheap model', maxWorkerSummaryTokens: 2000, readOnlyWorkers: true });
      rationale.push(`P1 decomposability ${p.decomposability.toFixed(2)} with read-only subtasks: orchestrator–workers (Anthropic research system +90.2% over single agent; centralized +80.8% on parallelizable finance, arXiv 2512.08296). Capacity goes to the delegator (arXiv 2607.07548).`);
      if (baselineKnown && p.baseline! >= 0.25 && p.baseline! < 0.45) rationale.push('P5 baseline in 25–45%: the centralized band of the scaling study.');
      addAvoid('peer mesh without a verifier (17.2× error amplification, arXiv 2512.08296)');
      if (p.latencySloS !== undefined && p.latencySloS < 120) rationale.push('P11 tight latency with breadth favors parallel fan-out; avoid sequential chains and MoA layers.');
    }

    // P6 ≫ context: map-reduce (possibly inside workers).
    if (p.contextRatio > 1) {
      if (topology === 'orchestrator-workers') params.mapReduceInsideWorkers = true;
      if (isWrite) params.readHelpers = 'map-reduce';
      else topology = 'map-reduce';
      Object.assign(params, { shardBy: 'document|entity', schemaValidatedExtraction: true });
      rationale.push(`P6 material is ${p.contextRatio.toFixed(1)}× the usable context: map-reduce with schema'd extraction (Chain-of-Agents, up to +10% over full-context and RAG, arXiv 2406.02818).`);
      addAvoid('stuffing the full corpus into one context (context rot; research/06 §1)');
    }

    // P2 write + P7 high: single writer + read-only reviewers.
    if (isWrite && p.consistencyNeed === 'high') {
      topology = highRisk ? 'single-writer-verifier' : 'single-writer-reviewers';
      Object.assign(params, { reviewers: 'fresh-context', smartFriend: 'comparable frontier model' });
      rationale.push('P2 writes with P7 high consistency need: keep writes single-threaded with clean-context reviewers and a "smart friend" consultant (Cognition 2026: actions carry implicit decisions; Devin Review finds ~2 bugs/PR).');
      addAvoid('parallel writers on shared state (conflicting implicit decisions, Cognition)');
    } else if (isWrite && p.separableWrites && p.denseTests && !highRisk) {
      // P2 write + separable + dense tests: isolated worktree workers behind a merge gate.
      topology = 'worktree-workers';
      addWrapper('merge-gate');
      const workers = Math.max(2, Math.round(p.decomposability * 10));
      params.workers = workers;
      if (workers > 5) addWrapper('hierarchical-planner');
      rationale.push(`P2 separable writes with dense tests: parallel workers in isolated worktrees, tests as the merge gate${workers > 5 ? ', hierarchical planner above 5 workers' : ''} (Cursor planner→worker hierarchy ~1,000 commits/hour; Anthropic C compiler with 16 agents).`);
      addAvoid('flat lock-based peer coordination (Cursor: 20 agents at the throughput of 2–3)');
    } else if (isWrite && p.separableWrites && !p.denseTests) {
      rationale.push('Separable writes but no dense tests: parallel writers need Workspace.fork plus a merge verifier (research/08 §8.5), so keep a single writer.');
    }

    if (topology === 'single-agent' && p.unclearRootCause) {
      topology = 'competing-hypotheses';
      Object.assign(params, { investigators: 3, testAgainstEnvironment: true, aggregate: 'vote' });
      rationale.push('Unclear root cause: competing-hypotheses investigators who test against the environment, to counter anchoring (Claude Code agent-teams guidance).');
      addAvoid('debate over pure reasoning without environment tests (a martingale, arXiv 2508.17536)');
    }
    if (topology === 'single-agent' && p.ideation && p.verifierFidelity < 0.3) {
      topology = 'tournament';
      Object.assign(params, { rating: 'elo', judge: 'pairwise, both orders' });
      rationale.push('No oracle and many alternatives: pairwise Elo tournament plus meta-review (AI co-scientist, arXiv 2502.18864).');
      addAvoid('absolute LLM scores for ranking alternatives (research/08 §4.2)');
    }
    if (topology === 'single-agent' && p.requestMix) {
      topology = 'router';
      rationale.push('Mixed-difficulty request stream: router/sidekick model routing (Devin Fusion 63.1 at $1.35 vs 63.6 at $3.51; RouteLLM >2× cost cuts).');
      addAvoid('the frontier model for every request');
    }
  }

  // P12 subjective: generator–evaluator (as the topology for a single agent, else as a wrapper).
  if (p.subjective) {
    if (topology === 'single-agent' && !locked) topology = 'generator-evaluator';
    else addWrapper('generator-evaluator');
    rationale.push('P12 subjective quality: generator–evaluator loop with a calibrated rubric and a fresh-context evaluator using real tools (Anthropic harness design: $9 solo run broken vs $200 harness working).');
    addAvoid('self-critique in the same context (no reliable gain without external feedback, arXiv 2310.01798)');
  }

  // P8 long horizon: relay wrapper.
  if (p.horizonWindows > 1) {
    addWrapper('relay');
    rationale.push(`P8 horizon ≈ ${p.horizonWindows} context windows: relay wrapper with durable spec, feature list and progress file, one feature per session, plus compaction or resets (Anthropic long-running harnesses).`);
    addAvoid('one-shot mega-context runs that declare victory early');
  }

  // P9 tool-heavy.
  if (p.toolCount > 12) {
    addWrapper('tool-search');
    rationale.push(`P9 ${p.toolCount} tools: tool search and fewer, broader tools; the coordination penalty compounds in tool-heavy environments (arXiv 2512.08296; Vercel removed 80% of tools).`);
    addAvoid('splitting tools across many agents');
  }

  if (topology === 'single-agent') addWrapper('verification-middleware');
  if (topology === 'single-writer-verifier') addWrapper('verifier-gate');

  return {
    topology,
    rationale,
    avoid,
    wrappers,
    params,
    validate:
      topology === 'single-agent'
        ? 'Baseline configuration: measure pass@1, cost per success and pass^k before trying topologies.'
        : 'Run this topology against the single agent at matched $ on paired pilot tasks; keep it only if the CI of the difference excludes 0 (the scaling study rule set is right ~87% of the time, arXiv 2512.08296).',
  };
}

/** Profile then select. */
export function recommendTopology(description: string, hints: ProfileHints = {}): TopologyRecommendation & { profile: TaskProfile } {
  const profile = profileTask(description, hints);
  return { ...selectTopology(profile), profile };
}

const LLM_FIELDS: Array<[ProfileField, 'number01' | 'number' | 'boolean' | 'level' | 'writes']> = [
  ['decomposability', 'number01'],
  ['writes', 'writes'],
  ['separableWrites', 'boolean'],
  ['verifierFidelity', 'number01'],
  ['denseTests', 'boolean'],
  ['contextRatio', 'number'],
  ['consistencyNeed', 'level'],
  ['horizonWindows', 'number'],
  ['toolCount', 'number'],
  ['risk', 'level'],
  ['subjective', 'boolean'],
  ['sequentialPlanning', 'boolean'],
  ['unclearRootCause', 'boolean'],
  ['ideation', 'boolean'],
  ['requestMix', 'boolean'],
];

/**
 * Ask a model to fill the profile JSON. Priority: hints > valid model fields > heuristics.
 * Measured quantities (baseline, oracleGap) are never guessed by the model.
 */
export async function llmProfileTask(provider: ModelProvider, model: string, description: string, hints: ProfileHints = {}, opts: { signal?: AbortSignal } = {}): Promise<TaskProfile> {
  const heuristic = profileTask(description, hints);
  const prompt = [
    'Estimate the orchestration-relevant properties of this agent task. Be conservative; when unsure, pick the value that favors a single agent.',
    `<task>\n${description}\n</task>`,
    'Respond with JSON only, with these fields:',
    '{"decomposability": 0..1 (can subtasks run without reading each other\'s outputs), "writes": "read"|"write"|"mixed", "separableWrites": boolean (disjoint file/module ownership), "verifierFidelity": 0..1 (quality of a programmatic oracle such as tests/compiler; 0 if none), "denseTests": boolean, "contextRatio": number (material needed ÷ ~150k tokens usable context), "consistencyNeed": "low"|"medium"|"high", "horizonWindows": number (context windows the work spans), "toolCount": integer, "risk": "low"|"medium"|"high" (irreversible or externally visible actions), "subjective": boolean, "sequentialPlanning": boolean, "unclearRootCause": boolean, "ideation": boolean, "requestMix": boolean}',
  ].join('\n\n');
  const res = await provider.generate({
    model,
    system: [{ text: 'You classify tasks for an agent-harness topology selector. Output JSON only.' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    tools: [],
    maxTokens: 800,
    signal: opts.signal,
  });
  let parsed: Record<string, unknown> = {};
  try {
    const v = extractJson(textOf(res.content));
    if (v && typeof v === 'object' && !Array.isArray(v)) parsed = v as Record<string, unknown>;
  } catch {
    return heuristic;
  }
  const out: TaskProfile = { ...heuristic, sources: { ...heuristic.sources } };
  const target = out as unknown as Record<string, unknown>;
  for (const [field, kind] of LLM_FIELDS) {
    if (hints[field] !== undefined || out.sources[field] === 'hint') continue;
    const v = parsed[field];
    const ok =
      kind === 'number01'
        ? typeof v === 'number' && v >= 0 && v <= 1
        : kind === 'number'
          ? typeof v === 'number' && Number.isFinite(v) && v >= 0
          : kind === 'boolean'
            ? typeof v === 'boolean'
            : kind === 'level'
              ? v === 'low' || v === 'medium' || v === 'high'
              : v === 'read' || v === 'write' || v === 'mixed';
    if (!ok) continue;
    target[field] = v;
    out.sources[field] = 'llm';
  }
  return out;
}
