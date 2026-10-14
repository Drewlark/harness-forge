/**
 * Subagents — delegate a self-contained task to a fresh-context child session.
 *
 * Why: sub-agent isolation is context compression. A child can burn tens of
 * thousands of tokens on reads and hand back a 1–2k-token report (Anthropic,
 * effective context engineering; research/06 §3.8). Anthropic's lead+subagent
 * research system scored +90.2% over a single agent, at ~15× chat tokens
 * (research/08 §2.3). The evidence also sets the limits:
 *  - isolate READS freely; keep WRITES in one decision thread (Cognition,
 *    "actions carry implicit decisions"; research/01 T13). `readOnly`
 *    definitions keep only tools annotated readOnly, and only then is the tool
 *    parallel-safe. Writers can run in an isolated fork (`isolation: 'fork'`).
 *  - "Never delegate understanding": the brief must be self-contained. The
 *    tool description tells the model how to brief (Claude Code's shipped
 *    delegation guidance) and to show restraint ("subagents multiply cost").
 *  - Nesting and fan-out are bounded: depth (default 2; Claude Code uses 3) and
 *    concurrent children per parent (default 8; Claude Code allows 20).
 *
 * Semantics:
 *  - Fresh context: the child sees only its system prompt + the brief.
 *    `config.parent` is set, so agentPath/depth are correct and events carry
 *    the child path. Every child event is re-emitted on the parent's sinks.
 *  - Abort: the child's signal is the tool-call signal, which aborts with the
 *    parent (and on tool timeout, default 30 min).
 *  - Budget: if the parent has `budget.pool` in state (budgetGovernor), the
 *    child shares it (default) or carves a fraction of what remains. Spend
 *    always rolls up. A child is not started once the pool is exhausted.
 *    Without a parent pool, a definition's explicit `budget.limits` still get
 *    a pool of their own.
 *  - Result: validated structured output (JSON) when `outputSchema` is set,
 *    else the final text capped at `maxResultTokens` (default 2000). Longer
 *    text is spilled in full to `.harness/subagents/<sessionId>.md` in the
 *    parent's environment.
 *  - Hooks: parent `policy`-tier hooks (guardrails such as protected paths or
 *    kill switch) are inherited by default. Parent config middleware (retry,
 *    fallback) is inherited too. Plugins are not, because they may hold
 *    per-session state.
 *  - The `subagent.start` / `subagent.end` hook events can only be fired by the
 *    core, so they are emitted as custom events on the parent.
 */
import { BudgetPool, budgetGovernor, type BudgetLimits } from '../autonomy/budget.ts';
import { s, validate, formatIssues } from '../core/schema.ts';
import { Session } from '../core/session.ts';
import type {
  AgentConfig,
  AgentEvent,
  Effort,
  Environment,
  HarnessPlugin,
  HookRegistration,
  JsonSchema,
  ModelProvider,
  RunResult,
  RunStatus,
  SessionHandle,
  SystemBlock,
  Tool,
  ToolResult,
} from '../core/types.ts';
import { emptyTotals, newId, truncateMiddle } from '../core/util.ts';
import { anySignal, carvePool, describeEnv, Semaphore } from './runner.ts';

export interface SubagentDefinition {
  name: string;
  /** For the delegating model: what this agent is good at and when to pick it. */
  description: string;
  system: string | SystemBlock[];
  /** Tools for the child, or 'inherit' the parent's config + plugin tools. */
  tools: Tool[] | 'inherit';
  model?: string;
  provider?: ModelProvider;
  plugins?: HarnessPlugin[];
  maxTurns?: number;
  /** Child must end with JSON matching this schema; the parent receives the validated JSON. */
  outputSchema?: JsonSchema;
  /** 'fork' runs the child in `env.fork()` (worktree / memory copy). Default 'shared'. */
  isolation?: 'shared' | 'fork';
  /** Keep only tools annotated readOnly. Read-only subagents are safe to run in parallel. */
  readOnly?: boolean;
  /** Relation to the parent's BudgetPool. Default 'share'. Explicit `limits` apply even when the parent has no pool. */
  budget?: 'share' | { fraction?: number; limits?: BudgetLimits };
  /** Extra AgentConfig fields (hooks, middleware, context, reasoning, pricing, …). */
  config?: Partial<Omit<AgentConfig, 'provider' | 'model' | 'env' | 'parent' | 'signal' | 'system' | 'tools'>>;
  /**
   * Reasoning effort for this agent (shorthand for `config.reasoning.effort`). Match effort to
   * the role: a search or summarizing agent rarely benefits from high effort, a reviewer or
   * planner often does. Unset: the child uses the provider default, not the parent's effort.
   */
  effort?: Effort;
  /** Ceiling for effort chosen per call (SubagentOptions.effort or the task tool's `effort`). */
  maxEffort?: Effort;
}

export interface SubagentOptions {
  /** Max depth of a child (root session is depth 0). Default 2. */
  maxDepth?: number;
  /** Concurrent children per parent session. Default 8. */
  maxConcurrency?: number;
  /** Cap on the text handed back to the parent. Default 2000 tokens (~7000 chars). */
  maxResultTokens?: number;
  /** Where oversized results are spilled in the parent environment. Default '.harness/subagents'. */
  spillDir?: string;
  /** Inherit parent hooks: 'policy' tier only (default), 'all', or 'none'. */
  inheritHooks?: 'policy' | 'all' | 'none';
  /** Inherit parent config middleware (retry, fallback, recorder). Default true. */
  inheritMiddleware?: boolean;
  /** Re-emit child events on the parent. Default true (a filter function narrows). */
  bubbleEvents?: boolean | ((e: AgentEvent) => boolean);
  /** Append a subagent framing block to the child's system prompt. Default true; a string replaces the text. */
  framing?: boolean | string;
  /** Extra abort signal (the parent's own signal is always honored). */
  signal?: AbortSignal;
  /** Effort for this spawn, overriding the definition's (capped at its `maxEffort`). */
  effort?: Effort;
}

export interface SubagentToolOptions extends Omit<SubagentOptions, 'signal'> {
  /** Tool name. Default 'task'. */
  name?: string;
  /** Tool timeout. Default 30 minutes. */
  timeoutMs?: number;
  /**
   * Let the delegating model pick reasoning effort per call (an optional `effort` parameter).
   * `true` offers low/medium/high; a list offers exactly those levels. Each agent's `maxEffort`
   * still caps the choice. Default false.
   */
  chooseEffort?: boolean | Effort[];
}

const EFFORT_ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Effort for a spawn: the per-call choice, else the definition's, capped at `maxEffort`. */
export function resolveSubagentEffort(def: Pick<SubagentDefinition, 'effort' | 'maxEffort' | 'config'>, requested?: Effort): Effort | undefined {
  const e = requested ?? def.effort ?? def.config?.reasoning?.effort;
  if (!e || !def.maxEffort) return e;
  return EFFORT_ORDER.indexOf(e) > EFFORT_ORDER.indexOf(def.maxEffort) ? def.maxEffort : e;
}

export interface SubagentRunResult extends RunResult {
  agent: string;
  agentPath: string[];
  /** False when the child was refused before starting (depth, budget, fork, abort). */
  started: boolean;
  /** Text handed to the parent (validated JSON or capped final text). */
  condensed: string;
  spillPath?: string;
  fork?: { id: string; kind: string; cwd: string; description?: string };
  forkEnv?: Environment;
}

const DEFAULT_FRAMING = [
  'You are a subagent. Another agent delegated the task below to you and will only see your final message, not your tool calls or intermediate reasoning.',
  'Work independently with your tools; nobody will answer questions. Stay inside the boundaries of the brief.',
  'End with a self-contained report: what you found or did, concrete evidence (file paths with line numbers, commands and their results, sources), what remains uncertain, and anything the delegating agent must verify. Keep it under ~1,500 words. If you wrote large artifacts, save them to files and reference the paths.',
].join('\n');

const subagentToolRegistry = new WeakSet<Tool>();
const limiters = new WeakMap<SessionHandle, Semaphore>();
const counters = new WeakMap<SessionHandle, number>();

function limiterFor(parent: SessionHandle, max: number): Semaphore {
  let l = limiters.get(parent);
  if (!l) limiters.set(parent, (l = new Semaphore(max)));
  return l;
}

function parentSignal(parent: SessionHandle): AbortSignal | undefined {
  const sig = (parent as { signal?: unknown }).signal;
  return sig instanceof AbortSignal ? sig : parent.config.signal;
}

function emitOn(parent: SessionHandle, name: string, data: unknown): void {
  parent.emit({ type: 'custom', sessionId: parent.id, agentPath: parent.agentPath, ts: Date.now(), name, data } as AgentEvent);
}

function notStarted(def: SubagentDefinition, parent: SessionHandle, status: RunStatus, reason: string): SubagentRunResult {
  return {
    status,
    finalText: '',
    reason,
    turns: 0,
    epochs: 0,
    usage: emptyTotals(),
    durationMs: 0,
    sessionId: newId('subagent'),
    agent: def.name,
    agentPath: [...parent.agentPath, def.name],
    started: false,
    condensed: reason,
  };
}

function resolveTools(parent: SessionHandle, def: SubagentDefinition, childDepth: number, maxDepth: number): Tool[] {
  const raw = def.tools === 'inherit' ? [...(parent.config.tools ?? []), ...(parent.config.plugins ?? []).flatMap((p) => p.tools ?? [])] : def.tools;
  const seen = new Set<string>();
  const out: Tool[] = [];
  for (const t of raw) {
    if (seen.has(t.name)) continue;
    if (def.readOnly && t.annotations?.readOnly !== true) continue;
    // At the depth limit, do not even show delegation tools to the child.
    if (childDepth >= maxDepth && subagentToolRegistry.has(t)) continue;
    seen.add(t.name);
    out.push(t);
  }
  return out;
}

function inheritedHooks(parent: SessionHandle, mode: SubagentOptions['inheritHooks']): HookRegistration<any>[] {
  if (mode === 'none') return [];
  const all = [...(parent.config.plugins ?? []).flatMap((p) => p.hooks ?? []), ...(parent.config.hooks ?? [])];
  return mode === 'all' ? all : all.filter((h) => h.tier === 'policy');
}

/**
 * Programmatic API: run `def` as a child of `parent` with `brief` as its only input.
 * Never throws for expected refusals; check `started` and `status`.
 */
export async function spawnSubagent(parent: SessionHandle, def: SubagentDefinition, brief: string, opts: SubagentOptions = {}): Promise<SubagentRunResult> {
  const maxDepth = opts.maxDepth ?? 2;
  const childDepth = parent.depth + 1;
  if (childDepth > maxDepth) {
    return notStarted(def, parent, 'error', `Subagent depth limit reached: a child of this agent would be at depth ${childDepth}, limit ${maxDepth}. Do this work yourself with your own tools.`);
  }
  const signal = anySignal(opts.signal, parentSignal(parent));
  if (signal?.aborted) return notStarted(def, parent, 'aborted', 'Parent run was aborted; subagent not started.');

  const parentPool = parent.state.get('budget.pool');
  const pool = parentPool instanceof BudgetPool ? parentPool : undefined;
  if (pool?.exhausted()) {
    return notStarted(def, parent, 'budget_exceeded', `Budget exhausted (${pool.describe()}); subagent not started. Stop delegating and finish with what you have.`);
  }

  let release: () => void;
  try {
    release = await limiterFor(parent, opts.maxConcurrency ?? 8).acquire(signal);
  } catch {
    return notStarted(def, parent, 'aborted', 'Aborted while waiting for a subagent slot.');
  }

  const n = (counters.get(parent) ?? 0) + 1;
  counters.set(parent, n);
  const label = `${def.name}#${n}`;
  const agentPath = [...parent.agentPath, label];
  const started = Date.now();

  try {
    // ----- environment -----
    const baseEnv = parent.config.env;
    let env: Environment = baseEnv;
    let forkEnv: Environment | undefined;
    if (def.isolation === 'fork') {
      if (baseEnv.fork) {
        forkEnv = await baseEnv.fork(label.replace(/[^a-zA-Z0-9_-]/g, '-'));
        env = forkEnv;
      } else if (def.readOnly) {
        emitOn(parent, 'degraded', { kind: 'subagent-fork-unavailable', detail: `${baseEnv.kind} cannot fork; read-only subagent ${label} runs in the shared environment` });
      } else {
        return notStarted(def, parent, 'error', `Subagent "${def.name}" requires an isolated fork but the ${baseEnv.kind} environment cannot fork. Do the work in this thread or use a worktree environment.`);
      }
    }

    // ----- config -----
    const tools = resolveTools(parent, def, childDepth, maxDepth);
    const plugins: HarnessPlugin[] = (def.plugins ?? []).map((p) => (def.readOnly && p.tools ? { ...p, tools: p.tools.filter((t) => t.annotations?.readOnly === true) } : p));
    let childPool: BudgetPool | undefined;
    if (pool) {
      childPool = def.budget && def.budget !== 'share' ? carvePool(pool, def.budget) : pool;
      plugins.push(budgetGovernor({ pool: childPool }));
    } else if (def.budget && def.budget !== 'share' && def.budget.limits && Object.values(def.budget.limits).some((v) => v)) {
      // No parent pool to carve from: still honor the definition's own explicit limits.
      childPool = new BudgetPool({ ...def.budget.limits });
      plugins.push(budgetGovernor({ pool: childPool }));
    }
    const framing = opts.framing === false ? '' : typeof opts.framing === 'string' ? opts.framing : DEFAULT_FRAMING;
    const baseSystem: SystemBlock[] = typeof def.system === 'string' ? [{ text: def.system }] : [...def.system];
    const system = framing ? [...baseSystem, { text: framing }] : baseSystem;
    const bubble = opts.bubbleEvents ?? true;
    const sinks = bubble === false ? [] : [(e: AgentEvent) => (typeof bubble === 'function' && !bubble(e) ? undefined : parent.emit(e))];

    const effort = resolveSubagentEffort(def, opts.effort);
    const cfg: AgentConfig = {
      ...def.config,
      name: def.name,
      provider: def.provider ?? parent.config.provider,
      model: def.model ?? parent.model,
      system,
      tools,
      env,
      plugins,
      hooks: [...inheritedHooks(parent, opts.inheritHooks ?? 'policy'), ...(def.config?.hooks ?? [])],
      middleware: [...((opts.inheritMiddleware ?? true) ? (parent.config.middleware ?? []) : []), ...(def.config?.middleware ?? [])],
      permissions: def.config?.permissions ?? parent.config.permissions,
      pricing: { ...(parent.config.pricing ?? {}), ...(def.config?.pricing ?? {}) },
      sinks: [...sinks, ...(def.config?.sinks ?? [])],
      maxTurns: def.maxTurns ?? def.config?.maxTurns,
      ...(effort ? { reasoning: { ...(def.config?.reasoning ?? {}), effort } } : {}),
      outputSchema: def.outputSchema,
      parent: { session: parent, name: label },
      signal,
      state: { ...(def.config?.state ?? {}), 'subagent.name': def.name, 'subagent.brief': brief },
    };

    emitOn(parent, 'subagent.start', {
      name: def.name,
      label,
      ...(effort ? { effort } : {}),
      task: truncateMiddle(brief, 2000).text,
      depth: childDepth,
      isolation: forkEnv ? 'fork' : 'shared',
      readOnly: !!def.readOnly,
      tools: tools.map((t) => t.name),
      ...(forkEnv ? { fork: describeEnv(forkEnv) } : {}),
    });

    const session = new Session(cfg);
    const result = await session.run(brief);

    // ----- result contract -----
    let text: string;
    let status = result.status;
    let reason = result.reason;
    if (def.outputSchema && status === 'completed') {
      const issues = result.output === undefined ? [{ path: 'output', message: 'missing' }] : validate(def.outputSchema, result.output, 'output');
      if (issues.length) {
        status = 'error';
        reason = `subagent did not produce valid structured output: ${formatIssues(issues)}`;
        text = result.finalText;
      } else text = JSON.stringify(result.output, null, 2);
    } else text = result.output !== undefined ? JSON.stringify(result.output, null, 2) : result.finalText;

    const maxChars = Math.floor((opts.maxResultTokens ?? 2000) * 3.5);
    let condensed = text;
    let spillPath: string | undefined;
    if (text.length > maxChars) {
      spillPath = `${opts.spillDir ?? '.harness/subagents'}/${result.sessionId}.md`;
      try {
        await baseEnv.writeFile(spillPath, `# Subagent ${label} (${status})\n\n## Brief\n\n${brief}\n\n## Result\n\n${text}\n`);
      } catch {
        spillPath = undefined;
      }
      condensed = truncateMiddle(text, maxChars, spillPath ? `omitted; the full report is saved at ${spillPath}` : 'omitted').text;
    }

    const fork = forkEnv ? describeEnv(forkEnv) : undefined;
    emitOn(parent, 'subagent.end', {
      name: def.name,
      label,
      status,
      reason,
      turns: result.turns,
      usage: result.usage,
      durationMs: Date.now() - started,
      ...(spillPath ? { spillPath } : {}),
      ...(fork ? { fork } : {}),
    });

    return { ...result, status, reason, agent: def.name, agentPath, started: true, condensed, spillPath, fork, forkEnv };
  } finally {
    release();
  }
}

function toolDescription(defs: SubagentDefinition[], opts: SubagentToolOptions): string {
  const cap = opts.maxResultTokens ?? 2000;
  const agents = defs
    .map((d) => {
      const traits = [d.readOnly ? 'read-only' : 'can write', d.isolation === 'fork' ? 'works in an isolated fork' : null, d.outputSchema ? 'returns JSON' : null].filter(Boolean).join(', ');
      return `- ${d.name} (${traits}): ${d.description}`;
    })
    .join('\n');
  return [
    `Delegate a self-contained task to a subagent. It works in a fresh context with its own tools and returns only a final report (capped at ~${cap} tokens; longer reports are saved to a file whose path is included).`,
    '',
    'Available agents:',
    agents,
    '',
    'How to brief: the subagent has none of your context. Brief it like a smart colleague who just walked into the room: the goal and why it matters, what you already know or ruled out, exact paths/names, the output you need back, and boundaries (what not to touch). Never delegate understanding: you synthesize the results and decide what to do next.',
    'When to use: broad reads (codebase exploration, search, log triage), independent questions that can run in parallel (call this tool several times in one response for read-only agents), and fresh-eyes review. Do not spawn a subagent for work you could finish yourself in a few tool calls; subagents multiply cost and time. Keep edits in one thread: agents that can write run one at a time, and forked agents change a copy, not your workspace.',
    'Errors: "depth limit" means do the work yourself; "budget exhausted" means stop delegating and finish with what you have; a non-completed status means the report is partial and must be verified.',
  ].join('\n');
}

/** A `task`-style tool that delegates to named subagent definitions. */
export function subagentTool(defs: SubagentDefinition[], opts: SubagentToolOptions = {}): Tool<{ agent?: string; task: string; description?: string; effort?: Effort }> {
  if (!defs.length) throw new Error('subagentTool requires at least one subagent definition');
  const names = defs.map((d) => d.name);
  if (new Set(names).size !== names.length) throw new Error(`duplicate subagent names: ${names.join(', ')}`);
  const allReadOnly = defs.every((d) => d.readOnly);
  const agentSchema = s.enum(names, 'Which subagent to delegate to');
  const effortChoices: Effort[] = opts.chooseEffort === true ? ['low', 'medium', 'high'] : Array.isArray(opts.chooseEffort) ? opts.chooseEffort : [];

  const tool: Tool<{ agent?: string; task: string; description?: string; effort?: Effort }> = {
    name: opts.name ?? 'task',
    description: toolDescription(defs, opts),
    inputSchema: s.object({
      agent: defs.length === 1 ? s.optional(agentSchema) : agentSchema,
      task: s.string('The complete, self-contained brief: goal, relevant context, expected output, boundaries.', { minLength: 1 }),
      description: s.optional(s.string('Short 3-6 word label for logs')),
      ...(effortChoices.length
        ? { effort: s.optional(s.enum(effortChoices, 'Reasoning effort for this subagent: low for lookups, search and summaries; high for debugging, review and design. Omit for the agent default.')) }
        : {}),
    }),
    // The core decides parallelism per tool (not per call), so only an all-read-only roster is parallel-safe.
    annotations: { readOnly: allReadOnly, parallelSafe: allReadOnly, effect: allReadOnly ? 'none' : 'at-least-once' },
    timeoutMs: opts.timeoutMs ?? 30 * 60_000,
    async execute(input, ctx): Promise<ToolResult> {
      const def = input.agent ? defs.find((d) => d.name === input.agent) : defs.length === 1 ? defs[0] : undefined;
      if (!def) return { content: `Unknown subagent "${input.agent ?? ''}". Available: ${names.join(', ')}.`, isError: true };
      const r = await spawnSubagent(ctx.session, def, input.task, { ...opts, signal: ctx.signal, ...(input.effort && effortChoices.includes(input.effort) ? { effort: input.effort } : {}) });
      const meta = { agentPath: r.agentPath, sessionId: r.sessionId, status: r.status, usage: r.usage, spillPath: r.spillPath, fork: r.fork, started: r.started };
      if (!r.started) return { content: r.reason ?? 'subagent was not started', isError: true, meta };
      const label = r.agentPath[r.agentPath.length - 1];
      const trailer = [
        `${r.turns} turns`,
        r.spillPath ? `full report: ${r.spillPath}` : null,
        r.fork ? `worked in fork ${r.fork.cwd} (${r.fork.kind}, id ${r.fork.id}); its changes are NOT in your workspace` : null,
      ]
        .filter(Boolean)
        .join('; ');
      if (r.status === 'completed') return { content: `${r.condensed}\n\n[subagent ${label} completed: ${trailer}]`, meta };
      const isError = r.status === 'error' || r.status === 'refused' || r.status === 'aborted';
      return {
        content: `[subagent ${label} ended with status "${r.status}"${r.reason ? `: ${r.reason}` : ''}. The report below is partial; verify it before relying on it.]\n\n${r.condensed || '(no output)'}\n\n[${trailer}]`,
        isError,
        meta,
      };
    },
  };
  subagentToolRegistry.add(tool);
  return tool;
}

/**
 * One delegation tool per definition (`task_<name>`). The core decides parallel
 * safety per tool, not per call, so this gives each agent exact annotations:
 * read-only agents can fan out in parallel even when writers are also available.
 */
export function subagentToolsPerAgent(defs: SubagentDefinition[], opts: SubagentToolOptions & { prefix?: string } = {}): Tool[] {
  const { prefix = 'task', ...rest } = opts;
  return defs.map((d) => subagentTool([d], { ...rest, name: `${prefix}_${d.name.replace(/[^A-Za-z0-9_-]/g, '_')}` }));
}

/** Whether a tool was created by `subagentTool` (used to hide delegation at the depth limit). */
export function isSubagentTool(tool: Tool): boolean {
  return subagentToolRegistry.has(tool);
}
