/**
 * Component registry — every composable piece, with the metadata needed to
 * choose it: what it does, when to use it, when not to, evidence, overhead.
 *
 * The registry powers `buildHarness(spec)`, `hforge components`, the generated
 * catalog (docs/COMPONENTS.md) and the harness-forge skill's selection guide.
 * Components contribute plugins/tools/middleware/sinks/verifiers; they never
 * reach into each other.
 */
import type { AgentEventSink, ContextStrategy, Environment, HarnessPlugin, HookRegistration, ModelMiddleware, ModelProvider, PermissionResolver, SessionHandle, Tool } from '../core/types.ts';
import type { Verifier } from '../autonomy/verifiers.ts';
import type { HarnessSpec } from './spec.ts';
import type { ModelProfile } from './profiles.ts';
import { stopGate } from '../autonomy/stop-gate.ts';
import { goalTracker } from '../autonomy/goal.ts';
import { stuckDetector, type RecoveryStep } from '../autonomy/stuck.ts';
import { loopJudge } from '../autonomy/loop-judge.ts';
import { budgetGovernor } from '../autonomy/budget.ts';
import { autoContinue, emptyTurnGuard } from '../autonomy/nudge.ts';
import { killSwitch, protectedPaths, steerFile } from '../autonomy/integrity.ts';
import { gitCheckpoints } from '../autonomy/checkpoint.ts';
import { consoleChannel, fileChannel, macosChannel, notifier, ntfyChannel, webhookChannel, type NotifyChannel, type NotifyLevel } from '../autonomy/notify.ts';
import { askHumanTool } from '../autonomy/human.ts';
import { planningPlugin } from '../tools/todo.ts';
import { artifactTracker } from '../context/artifacts.ts';
import { contextAwareness } from '../context/strategies.ts';
import { retry, callTimeout } from '../providers/middleware.ts';

export type ComponentCategory = 'autonomy' | 'context' | 'guardrails' | 'tools' | 'orchestration' | 'integrations' | 'telemetry' | 'providers';

export interface BuildContext {
  spec: HarnessSpec;
  task?: string;
  env: Environment;
  provider: ModelProvider;
  model: string;
  /** Provider + model to use for utility side calls (judges, approvers, summaries). */
  utility: { provider: ModelProvider; model: string };
  profile: ModelProfile;
  verifier(name: string): Verifier;
  verifiers(names?: string[]): Verifier[];
}

export interface ComponentOutput {
  plugins?: HarnessPlugin[];
  tools?: Tool[];
  hooks?: HookRegistration<any>[];
  middleware?: ModelMiddleware[];
  sinks?: AgentEventSink[];
  context?: ContextStrategy;
  permissions?: PermissionResolver;
  providerOptions?: Record<string, unknown>;
  /** Called once the session exists (e.g. to attach sinks that need the session). */
  onSession?: (session: SessionHandle) => void;
}

export interface ComponentDef {
  name: string;
  category: ComponentCategory;
  summary: string;
  whenToUse: string;
  avoidWhen?: string;
  evidence?: string;
  /** Token / latency overhead. */
  overhead: 'none' | 'low' | 'moderate' | 'high';
  /** Documented options: name → description (with default). */
  options?: Record<string, string>;
  build(options: Record<string, any>, ctx: BuildContext): ComponentOutput | Promise<ComponentOutput>;
}

const registry = new Map<string, ComponentDef>();

export function registerComponent(def: ComponentDef): void {
  registry.set(def.name, def);
}

export function getComponent(name: string): ComponentDef {
  const def = registry.get(name);
  if (!def) throw new Error(`unknown component "${name}". Known: ${[...registry.keys()].sort().join(', ')}`);
  return def;
}

export function listComponents(category?: ComponentCategory): ComponentDef[] {
  return [...registry.values()].filter((d) => !category || d.category === category).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Built-in components (autonomy, context, tools, providers)
// ---------------------------------------------------------------------------

const LADDERS: Record<string, RecoveryStep[]> = {
  default: [{ kind: 'nudge' }, { kind: 'replan' }, { kind: 'reset-context' }, { kind: 'stop', notify: true }],
  patient: [{ kind: 'nudge' }, { kind: 'nudge' }, { kind: 'replan' }, { kind: 'reset-context' }, { kind: 'replan' }, { kind: 'stop', notify: true }],
  strict: [{ kind: 'nudge' }, { kind: 'stop', notify: true }],
};

registerComponent({
  name: 'autonomy/goal',
  category: 'autonomy',
  summary: 'In-session goal tracking: the agent must call update_goal; completion is verified by the harness and audited once before it is accepted; blocked/impossible are explicit, validated exits; stopping early gets a Codex-style continuation + completion audit.',
  whenToUse: 'Any autonomous run with a checkable objective where you want the agent to keep going without human nudges.',
  avoidWhen: 'Interactive chat or tasks with no definable end state.',
  evidence: 'Codex /goal continuation template; ImpossibleBench (explicit impossible exit cut test tampering 54%→9%); Claude Code /goal.',
  overhead: 'low',
  options: { objective: 'defaults to the task prompt', verifiers: 'verifier names (default: all spec verifiers)', maxContinuations: 'default 30', allowImpossible: 'default true', blockedRepeats: 'default 3', auditBeforeAccept: 'default true: the first passing completion claim gets a requirement-by-requirement audit' },
  build: (o, ctx) => ({
    plugins: [goalTracker({ objective: o.objective ?? ctx.task ?? ctx.spec.description ?? 'Complete the task.', requirements: o.requirements, verifiers: ctx.verifiers(o.verifiers), maxContinuations: o.maxContinuations, allowImpossible: o.allowImpossible, blockedRepeats: o.blockedRepeats, auditBeforeAccept: o.auditBeforeAccept })],
  }),
});

registerComponent({
  name: 'autonomy/stop-gate',
  category: 'autonomy',
  summary: 'Refuses to let the agent finish until verifiers pass (tests, builds, file checks, judges); feeds back failures; capped by maxBlocks → status "unverified".',
  whenToUse: 'Whenever "done" is checkable. Lighter than autonomy/goal (no tool, no audit prompt).',
  avoidWhen: 'Verifiers are slow relative to turn time and the agent stops often (use goal + verification on update_goal instead).',
  evidence: 'Claude Code Stop hooks (block cap 8); LangChain PreCompletionChecklist part of +13.7pp Terminal-Bench gains; MAST: objective verification +15.6%.',
  overhead: 'moderate',
  options: { verifiers: 'verifier names (default: all)', maxBlocks: 'default 8', onExhausted: "'unverified' | 'allow'" },
  build: (o, ctx) => ({ plugins: [stopGate({ verifiers: ctx.verifiers(o.verifiers), maxBlocks: o.maxBlocks, onExhausted: o.onExhausted })] }),
});

registerComponent({
  name: 'autonomy/stuck-detector',
  category: 'autonomy',
  summary: 'Detects repeated calls, error loops/streaks, edit oscillation, no progress, stop churn; escalates nudge → replan → context reset → (stronger model) → stop.',
  whenToUse: 'Every unattended run.',
  evidence: 'Thresholds from opencode (3), OpenHands (4/3/6), Gemini CLI (5); none of ADK/Mastra/LibreChat ship stuck detection.',
  overhead: 'none',
  options: { ladder: "'default' | 'patient' | 'strict'", repeatThreshold: 'default 3', noProgressTurns: 'default 25', escalateModel: 'model id to switch to before stopping' },
  build: (o) => {
    const ladder = [...(LADDERS[o.ladder ?? 'default'] ?? LADDERS.default)];
    if (o.escalateModel) ladder.splice(ladder.length - 1, 0, { kind: 'escalate-model', model: o.escalateModel });
    return { plugins: [stuckDetector({ ...o, ladder })] };
  },
});

registerComponent({
  name: 'autonomy/loop-judge',
  category: 'autonomy',
  summary: 'Periodic cheap-model judge for semantic loops that exact matching misses; advises, then forces a context reset on repeat confirmation.',
  whenToUse: 'Long runs (>30 turns) on open-ended tasks.',
  avoidWhen: 'Short tasks; tight budgets.',
  evidence: 'Gemini CLI loopDetectionService (after 30 turns, window 20, confidence ≥0.9).',
  overhead: 'low',
  options: { afterTurns: 'default 30', threshold: 'default 0.9' },
  build: (o, ctx) => ({ plugins: [loopJudge({ provider: ctx.utility.provider, model: ctx.utility.model, ...o })] }),
});

registerComponent({
  name: 'autonomy/budget',
  category: 'autonomy',
  summary: 'Hard/soft limits on cost, tokens, turns, tool calls, wall clock; states them to the agent up front with advice on batching, warns at 50/80%, one wrap-up turn, then stops with budget_exceeded. Shareable pool across subagents/episodes.',
  whenToUse: 'Always for unattended runs (spec.limits adds it automatically).',
  evidence: 'Runaway multi-agent loops ($47k incident); Codex budget wrap-up template; ralph-orchestrator defaults.',
  overhead: 'none',
  options: { maxCostUsd: '', maxTokens: '', maxTurns: '', maxToolCalls: '', maxWallClockMs: '', announce: 'default true: state the limits in the system prompt' },
  build: (o) => ({ plugins: [budgetGovernor(o)] }),
});

registerComponent({
  name: 'autonomy/auto-continue',
  category: 'autonomy',
  summary: 'Tells the agent no human is present; blocks stops that ask questions / seek permission / hand work back, and hedged unverified completions.',
  whenToUse: 'Autonomous runs, especially with models that tend to ask "want me to…?".',
  evidence: 'METR: GPT-5/Codex asked "If you want, I can also commit these changes" in fully automated runs; karpathy autoresearch NEVER STOP clause.',
  overhead: 'none',
  options: { maxNudges: 'default 5', decisionsFile: 'default DECISIONS.md', requireEvidence: 'default true' },
  build: (o) => ({ plugins: [autoContinue(o), emptyTurnGuard()] }),
});

registerComponent({
  name: 'autonomy/protected-paths',
  category: 'autonomy',
  summary: 'Policy-tier deny of writes (file tools + parsed shell write targets) to tests, graders, CI config, harness files.',
  whenToUse: 'Coding tasks with existing tests you want preserved; any run where the agent could tamper with its own checks.',
  avoidWhen: 'The task legitimately requires editing those files (scope patterns narrowly).',
  evidence: 'ImpossibleBench: read-only tests remove modification-based cheating; METR: prompts alone have negligible effect.',
  overhead: 'none',
  options: { patterns: 'glob list, e.g. ["tests/**","**/*.test.ts"]', shell: 'default true' },
  build: (o) => ({ plugins: [protectedPaths({ patterns: o.patterns ?? ['tests/**', '**/*.test.*', '**/test_*.py', '.harness/**'], reason: o.reason, shell: o.shell })] }),
});

registerComponent({
  name: 'autonomy/operator-controls',
  category: 'autonomy',
  summary: 'Kill switch file (AGENT_STOP) that blocks all tool calls and stops the run + STEER.md operator steering injected at the next turn.',
  whenToUse: 'Every long unattended run — cheap out-of-band control without killing the process.',
  evidence: 'anthropics/cwc-long-running-agents kill-switch.sh and steer.sh.',
  overhead: 'none',
  options: { killFile: 'default AGENT_STOP', steerFile: 'default STEER.md' },
  build: (o) => ({ plugins: [killSwitch({ file: o.killFile }), steerFile({ file: o.steerFile })] }),
});

registerComponent({
  name: 'autonomy/git-checkpoints',
  category: 'autonomy',
  summary: 'Git commits as checkpoints (on stop, after N file changes, per turn, before context resets).',
  whenToUse: 'Any file-mutating autonomous run in a git repo (or with init:true).',
  evidence: 'Ralph/Anthropic commit per verified unit; Claude Code checkpoints miss bash-made changes.',
  overhead: 'low',
  options: { on: "['stop'|'files-changed'|'turn'|'compact']", everyNChanges: 'default 5', init: 'default false', branch: 'optional checkpoint branch' },
  build: (o) => ({ plugins: [gitCheckpoints(o)] }),
});

registerComponent({
  name: 'autonomy/notify',
  category: 'autonomy',
  summary: 'Notifications on completion / needs_human / errors via console, macOS, webhook (Slack-compatible), ntfy, or file.',
  whenToUse: 'Overnight runs where someone should find out what happened (and only be woken for needs_human).',
  overhead: 'none',
  options: { channels: "list of 'console' | 'macos' | {webhook:url} | {ntfy:url} | {file:path}", minLevel: "default 'done'" },
  build: (o) => {
    const channels: NotifyChannel[] = (o.channels ?? ['console']).map((c: any) => (c === 'console' ? consoleChannel() : c === 'macos' ? macosChannel() : c.webhook ? webhookChannel(c.webhook) : c.ntfy ? ntfyChannel(c.ntfy) : fileChannel(c.file)));
    return { plugins: [notifier({ channels, minLevel: o.minLevel as NotifyLevel, title: o.title })] };
  },
});

registerComponent({
  name: 'autonomy/ask-human',
  category: 'autonomy',
  summary: 'ask_human tool answered by a real human channel (with timeout), else an oracle model with project context, else "decide yourself"; answers logged to a decisions file.',
  whenToUse: 'Tasks with genuine ambiguity where a delegate with the spec can answer (replaces human nudges).',
  avoidWhen: 'Fully specified tasks (it invites unnecessary questions).',
  evidence: 'Claude Agent SDK routes AskUserQuestion to canUseTool; 12-factor agents #7 (contact humans with tool calls).',
  overhead: 'low',
  options: { oracle: 'default true (uses utility model)', decisionsFile: 'default DECISIONS.md', contextFiles: 'files given to the oracle' },
  build: (o, ctx) => ({
    tools: [
      askHumanTool({
        decisionsFile: o.decisionsFile ?? 'DECISIONS.md',
        oracle:
          o.oracle === false
            ? undefined
            : {
                provider: ctx.utility.provider,
                model: ctx.utility.model,
                context: async () => {
                  const parts: string[] = [ctx.task ? `Task: ${ctx.task}` : ''];
                  for (const f of o.contextFiles ?? []) if (await ctx.env.exists(f)) parts.push(`## ${f}\n${(await ctx.env.readFile(f)).slice(0, 20_000)}`);
                  return parts.join('\n\n');
                },
              },
      }),
    ],
  }),
});

registerComponent({
  name: 'tools/planning',
  category: 'tools',
  summary: 'todo_write tool with periodic recitation of the plan (attention anchor), optionally persisted to a file.',
  whenToUse: 'Older/weaker models and very long multi-step tasks; UI progress.',
  avoidWhen: 'Newest frontier models on short tasks (Claude Code disabled TodoWrite for them; Amp removed todos).',
  evidence: 'Manus todo.md recitation; Warp +2% SWE-bench; counter-evidence from Claude Code/Amp removals.',
  overhead: 'low',
  options: { file: 'optional persisted plan file', reciteEveryTurns: 'default 8' },
  build: (o) => ({ plugins: [planningPlugin(o)] }),
});

registerComponent({
  name: 'context/artifact-tracker',
  category: 'context',
  summary: 'Deterministic record of files changed/read and commands run, injected into summaries and handoffs.',
  whenToUse: 'Always with summarize/handoff/escalating context strategies.',
  evidence: 'Factory compaction probes: all LLM summarizers scored 2.2–2.5/5 on artifact trail.',
  overhead: 'none',
  build: () => ({ plugins: [artifactTracker()] }),
});

registerComponent({
  name: 'context/awareness',
  category: 'context',
  summary: 'System note that context is managed automatically so the model does not wrap up early.',
  whenToUse: 'Long runs with any context strategy; models showing "context anxiety".',
  evidence: 'Anthropic: Sonnet 4.5 context anxiety; context-awareness prompt in Claude prompting best practices.',
  overhead: 'none',
  build: () => ({ plugins: [contextAwareness()] }),
});

registerComponent({
  name: 'providers/resilience',
  category: 'providers',
  summary: 'Generous exponential-backoff retries for 429/529/5xx/network errors and a hard per-call timeout.',
  whenToUse: 'Every long-running harness (overload/rate limits can last minutes).',
  evidence: 'CLAUDE_CODE_RETRY_WATCHDOG retries 429/529 indefinitely with ≤5 min backoff.',
  overhead: 'none',
  options: { maxAttempts: 'default 8', callTimeoutMs: 'default 15 min' },
  build: (o) => ({ middleware: [retry({ maxAttempts: o.maxAttempts ?? 8 }), callTimeout(o.callTimeoutMs ?? 15 * 60_000)] }),
});
