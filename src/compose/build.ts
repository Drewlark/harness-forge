/**
 * buildHarness — resolve a HarnessSpec into a runnable harness.
 *
 *   spec ──► provider + environment + profile ──► tools preset ──► components
 *        ──► context strategy ──► permissions ──► limits ──► telemetry
 *        ──► AgentConfig (+ outer loop driver when spec.outerLoop is set)
 *
 * The result exposes the concrete AgentConfig and a human-readable plan
 * (`describe()`), so what will be sent to the model is never hidden.
 */
import path from 'node:path';
import { Session } from '../core/session.ts';
import type { AgentConfig, AgentEventSink, ContextStrategy, Environment, HarnessPlugin, HookRegistration, ModelMiddleware, ModelProvider, PermissionResolver, RunResult, Tool } from '../core/types.ts';
import { AnthropicProvider } from '../providers/anthropic.ts';
import { OpenAICompatibleProvider } from '../providers/openai-compatible.ts';
import { LocalEnvironment } from '../env/local.ts';
import { MemoryEnvironment } from '../env/memory.ts';
import { fsTools, readTool, writeTool, editTool, multiEditTool, listTool } from '../tools/fs.ts';
import { applyPatchTool } from '../tools/apply-patch.ts';
import { bashTool, backgroundShellTools } from '../tools/shell.ts';
import { globTool, grepTool } from '../tools/search.ts';
import { ALL_SNIPPETS } from '../prompts/library.ts';
import { commandVerifier, fileVerifier, llmJudgeVerifier, todoVerifier, type Verifier } from '../autonomy/verifiers.ts';
import { diffIntegrityVerifier } from '../autonomy/integrity.ts';
import { budgetGovernor, BudgetPool } from '../autonomy/budget.ts';
import { denyAndContinue, modelApprover } from '../autonomy/human.ts';
import { jsonlJournal } from '../autonomy/journal.ts';
import { defaultEpisodePrompt, featureListTaskSource, markdownTaskSource, runOuterLoop, type OuterLoopResult } from '../autonomy/outer-loop.ts';
import { maskObservations, summarizeHistory, handoffReset, escalatingContext, slidingWindow, anthropicNativeContext, cacheAwareContext } from '../context/strategies.ts';
import { profileFor, type ModelProfile } from './profiles.ts';
import { getComponent, type BuildContext, type ComponentOutput } from './registry.ts';
import { EXTRA_TOOLS } from './tool-registry.ts';
import './components-extra.ts'; // registers orchestration / telemetry / guardrails / integrations components
import { validateSpec, type HarnessSpec, type VerifierSpec } from './spec.ts';

export interface BuildOptions {
  /** The task prompt (components like autonomy/goal use it as the objective). */
  task?: string;
  /** Override provider (e.g. ScriptedProvider in tests). */
  provider?: ModelProvider;
  utilityProvider?: ModelProvider;
  env?: Environment;
  sinks?: AgentEventSink[];
  /** Additional plugins/tools appended after spec components. */
  plugins?: HarnessPlugin[];
  tools?: Tool[];
  signal?: AbortSignal;
  budgetPool?: BudgetPool;
}

export interface BuiltHarness {
  spec: HarnessSpec;
  config: AgentConfig;
  env: Environment;
  profile: ModelProfile;
  verifiers: Map<string, Verifier>;
  /** Components that were resolved (name → overhead) — for audit/ablation. */
  components: string[];
  describe(): string;
  run(prompt?: string): Promise<RunResult>;
  /** Only when spec.outerLoop is set. */
  runLoop?(): Promise<OuterLoopResult>;
  dispose(): Promise<void>;
}

export function createProvider(model: HarnessSpec['model']): ModelProvider {
  switch (model.provider) {
    case 'anthropic':
      return new AnthropicProvider({ apiKey: model.apiKeyEnv ? process.env[model.apiKeyEnv] : undefined, baseURL: model.baseURL });
    case 'openai-compatible':
      return new OpenAICompatibleProvider({
        apiKey: model.apiKeyEnv ? process.env[model.apiKeyEnv] : process.env.OPENAI_API_KEY,
        baseURL: model.baseURL,
        name: model.baseURL ? new URL(model.baseURL).hostname : 'openai',
        stream: model.stream ?? isLocalBaseURL(model.baseURL),
        ...(model.contextWindow ? { capabilities: { contextWindow: model.contextWindow } } : {}),
      });
    case 'scripted':
      throw new Error('scripted provider must be passed programmatically via BuildOptions.provider');
  }
}

/** True for servers on this machine or the local network, where long non-streamed calls are common. */
export function isLocalBaseURL(baseURL: string | undefined): boolean {
  if (!baseURL) return false;
  let host: string;
  try {
    host = new URL(baseURL).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  return host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.endsWith('.local') || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

export async function createEnvironment(e: HarnessSpec['environment']): Promise<Environment> {
  const cwd = path.resolve(e.cwd ?? process.cwd());
  if (e.kind === 'memory') return new MemoryEnvironment({}, '/workspace');
  if (e.kind === 'local') return new LocalEnvironment({ cwd });
  // Sandboxed kinds live in src/env (optional module set); fall back loudly if unavailable.
  try {
    const envModule = '../env/index.ts';
    const mod: any = await import(envModule);
    const network = e.network === undefined ? 'none' : e.network;
    const netPolicy = network === 'none' ? { mode: 'none' } : network === 'all' ? { mode: 'all' } : { mode: 'allowlist', allow: network.allow };
    const filesystem = mod.workspaceWritePolicy({ extraWrite: e.writable });
    if (e.kind === 'auto') {
      const best = await mod.bestLocalEnvironment({ cwd, policy: { filesystem, network: netPolicy }, onWarning: (m: string) => process.stderr.write(`[harness-forge] ${m}\n`) });
      return best.env;
    }
    if (e.kind === 'seatbelt') return new mod.SeatbeltEnvironment({ cwd, filesystem, network: netPolicy });
    if (e.kind === 'bwrap') return new mod.BwrapEnvironment({ cwd, filesystem, network: netPolicy });
    if (e.kind === 'docker') return new mod.DockerEnvironment({ cwd, image: e.image ?? 'node:22', network: netPolicy });
    if (e.kind === 'worktree') return await mod.WorktreeEnvironment.create(cwd);
  } catch (err) {
    process.stderr.write(`[harness-forge] sandbox environment "${e.kind}" unavailable (${(err as Error).message}); using unsandboxed local environment\n`);
  }
  if (e.kind === 'auto') return new LocalEnvironment({ cwd });
  throw new Error(`environment kind "${e.kind}" is not available in this installation`);
}

export function toolsForPreset(spec: HarnessSpec, profile: ModelProfile): Tool[] {
  const fsOpts = { requireRead: profile.readBeforeEdit };
  const edit = profile.editFormat === 'apply_patch' ? [applyPatchTool()] : profile.editFormat === 'both' ? [editTool(fsOpts), multiEditTool(fsOpts), applyPatchTool()] : [editTool(fsOpts), multiEditTool(fsOpts)];
  const search = profile.searchTools ? [globTool(), grepTool()] : [];
  let tools: Tool[];
  switch (spec.tools.preset) {
    case 'coding':
      tools = [readTool(fsOpts), writeTool(fsOpts), ...edit, listTool(), ...search, bashTool(), ...backgroundShellTools()];
      break;
    case 'readonly':
      tools = [readTool(), listTool(), globTool(), grepTool()];
      break;
    case 'research':
      tools = [readTool(), listTool(), globTool(), grepTool(), writeTool({ requireRead: false })];
      break;
    case 'minimal':
      tools = [...fsTools(fsOpts).filter((t) => ['read', 'write', 'edit'].includes(t.name)), bashTool()];
      break;
    case 'none':
      tools = [];
  }
  for (const name of spec.tools.add ?? []) {
    if (tools.some((t) => t.name === name)) continue;
    const make = EXTRA_TOOLS[name];
    if (!make) throw new Error(`unknown tool "${name}" in tools.add; known: ${Object.keys(EXTRA_TOOLS).join(', ')}`);
    tools.push(...make(profile));
  }
  const remove = new Set(spec.tools.remove ?? []);
  return tools.filter((t) => !remove.has(t.name));
}

export { EXTRA_TOOLS, registerTool } from './tool-registry.ts';

function buildVerifier(v: VerifierSpec, utility: { provider: ModelProvider; model: string }): Verifier {
  if ('command' in v) return commandVerifier({ name: v.name, command: v.command, timeoutMs: v.timeoutMs, hint: v.hint });
  if ('judge' in v) return llmJudgeVerifier({ name: v.name, provider: utility.provider, model: v.judge.model ?? utility.model, rubric: v.judge.rubric, threshold: v.judge.threshold });
  if ('files' in v) return fileVerifier({ name: v.name, ...v.files });
  if ('todos' in v) return todoVerifier();
  return diffIntegrityVerifier({ name: v.name });
}

export function composeSystemPrompt(spec: HarnessSpec, profile: ModelProfile, env: Environment): string {
  const parts: string[] = [];
  parts.push(spec.system ?? 'You are a highly capable autonomous agent. Work carefully, verify your work, and keep the user\'s objective intact.');
  if (profile.notes) parts.push(profile.notes);
  for (const id of spec.prompts ?? []) {
    const s = ALL_SNIPPETS.find((x) => x.id === id);
    if (!s) throw new Error(`unknown prompt snippet "${id}"`);
    parts.push(s.text);
  }
  parts.push(`<environment>\n${env.describe?.() ?? env.kind}\nWorkspace root: ${env.cwd}\n</environment>`);
  return parts.join('\n\n');
}

export async function buildHarness(spec: HarnessSpec, opts: BuildOptions = {}): Promise<BuiltHarness> {
  const problems = validateSpec(spec);
  if (problems.length) throw new Error(`invalid harness spec "${spec.name}":\n- ${problems.join('\n- ')}`);

  const provider = opts.provider ?? createProvider(spec.model);
  const utility = { provider: opts.utilityProvider ?? provider, model: spec.model.utilityModel ?? spec.model.model };
  const env = opts.env ?? (await createEnvironment(spec.environment));
  const profile = profileFor(spec.model.model, spec.model.profile);

  const verifiers = new Map<string, Verifier>();
  for (const v of spec.verifiers ?? []) verifiers.set(v.name, buildVerifier(v, utility));
  // Pin diff-integrity baselines now, before the agent (or checkpoints) can commit and hide changes from `git diff`.
  for (const v of verifiers.values()) if ('setBaseline' in v) await (v as ReturnType<typeof diffIntegrityVerifier>).setBaseline(env);
  const ctx: BuildContext = {
    spec,
    task: opts.task,
    env,
    provider,
    model: spec.model.model,
    utility,
    profile,
    verifier: (n) => {
      const v = verifiers.get(n);
      if (!v) throw new Error(`unknown verifier "${n}"`);
      return v;
    },
    verifiers: (names) => (names ? names.map((n) => ctx.verifier(n)) : [...verifiers.values()].filter((v) => v.name !== 'diff-integrity' || true)),
  };

  const tools: Tool[] = [...toolsForPreset(spec, profile), ...(opts.tools ?? [])];
  const plugins: HarnessPlugin[] = [];
  const middleware: ModelMiddleware[] = [];
  const sinks: AgentEventSink[] = [...(opts.sinks ?? [])];
  const hooks: HookRegistration<any>[] = [];
  let providerOptions: Record<string, unknown> = {};
  let permissions: PermissionResolver | undefined;
  let context: ContextStrategy | undefined;
  const used: string[] = [];

  const absorb = (out: ComponentOutput) => {
    plugins.push(...(out.plugins ?? []));
    // `onSession` is part of the component contract: run it when each session is set up.
    if (out.onSession) plugins.push({ name: 'component:on-session', setup: out.onSession });
    tools.push(...(out.tools ?? []));
    middleware.push(...(out.middleware ?? []));
    sinks.push(...(out.sinks ?? []));
    hooks.push(...(out.hooks ?? []));
    if (out.context) context = out.context;
    if (out.permissions) permissions = out.permissions;
    if (out.providerOptions) providerOptions = mergeProviderOptions(providerOptions, out.providerOptions);
  };

  for (const ref of spec.components ?? []) {
    if (ref.enabled === false) continue;
    const def = getComponent(ref.use);
    absorb(await def.build(ref.with ?? {}, ctx));
    used.push(ref.use);
  }

  // Context strategy
  const c = spec.context;
  if (c && c.strategy !== 'none') {
    const w: any = { ...(c.with ?? {}) };
    if (!w.provider && utility.provider !== provider) w.provider = utility.provider;
    switch (c.strategy) {
      case 'mask':
        context = maskObservations(w);
        break;
      case 'summarize':
        context = summarizeHistory(w);
        break;
      case 'handoff': {
        const h = handoffReset(w);
        context = h.strategy;
        plugins.push(h.plugin);
        break;
      }
      case 'escalating': {
        const e = escalatingContext(w);
        context = e.strategy;
        plugins.push(...e.plugins);
        break;
      }
      case 'sliding':
        context = slidingWindow(w);
        break;
      case 'anthropic-native':
        providerOptions = mergeProviderOptions(providerOptions, anthropicNativeContext(w).providerOptions);
        break;
    }
    if (context && c.cacheTtlSeconds) {
      context = cacheAwareContext(context, { ttlMs: c.cacheTtlSeconds * 1000, profile: w.profile });
      used.push('context/cache-aware');
    }
    used.push(`context/${c.strategy}`);
  }

  // Permissions
  const p = spec.permissions;
  if (p) {
    if (p.mode === 'plan') {
      const ro = new Set(tools.filter((t) => t.annotations?.readOnly).map((t) => t.name));
      hooks.push({ event: 'tool.call', name: 'plan-mode', tier: 'policy', priority: 5, handler: ({ payload }: any) => (ro.has(payload.call.name) ? undefined : { decision: 'deny', reason: 'plan mode: only read-only tools are allowed' }) });
    }
    if (p.rules) {
      try {
        const guardrailsModule = '../guardrails/index.ts';
        const mod: any = await import(guardrailsModule);
        if (mod.permissionRules) {
          plugins.push(mod.permissionRules({ ...p.rules, defaultDecision: 'allow' }));
          used.push('guardrails/permission-rules');
        }
      } catch {
        throw new Error('spec.permissions.rules requires the guardrails module (src/guardrails)');
      }
    }
    if (!permissions && p.mode !== 'interactive') {
      permissions = p.approver === 'model' ? modelApprover({ provider: utility.provider, model: utility.model }) : denyAndContinue();
    }
  }

  // Limits
  const l = spec.limits;
  const pool = opts.budgetPool ?? (l ? new BudgetPool({ maxCostUsd: l.maxCostUsd, maxTokens: l.maxTokens, maxTurns: l.maxTurns, maxToolCalls: l.maxToolCalls, maxWallClockMs: l.maxWallClockMinutes ? l.maxWallClockMinutes * 60_000 : undefined }) : undefined);
  if (pool && !spec.outerLoop) plugins.push(budgetGovernor({ pool }));

  // Telemetry
  const t = spec.telemetry;
  if (t?.journal) sinks.push(jsonlJournal(path.resolve(env.cwd, t.journal)));
  if (t?.console) {
    try {
      const telemetryModule = '../telemetry/index.ts';
      const mod: any = await import(telemetryModule);
      if (mod.consoleSink) sinks.push(mod.consoleSink({ verbose: t.console === 'verbose' }));
    } catch {
      sinks.push((e) => {
        if (e.type === 'tool.start') process.stderr.write(`  → ${e.call.name} ${JSON.stringify(e.call.input).slice(0, 120)}\n`);
        if (e.type === 'model.response' && e.text) process.stderr.write(`${e.text.slice(0, 400)}\n`);
      });
    }
  }

  const system = composeSystemPrompt(spec, profile, env);
  const config: AgentConfig = {
    name: spec.name,
    provider,
    model: spec.model.model,
    system,
    tools,
    env,
    plugins: [...plugins, ...(opts.plugins ?? [])],
    hooks,
    middleware,
    context,
    permissions,
    sinks,
    maxTurns: spec.maxTurns ?? l?.maxTurns ?? 200,
    maxTokens: spec.model.maxTokens,
    reasoning: spec.model.effort ? { effort: spec.model.effort } : profile.reasoning,
    providerOptions: Object.keys(providerOptions).length ? providerOptions : undefined,
    toolExecution: { maxResultChars: profile.maxResultChars },
    signal: opts.signal,
  };

  const built: BuiltHarness = {
    spec,
    config,
    env,
    profile,
    verifiers,
    components: used,
    describe: () => describeHarness(built),
    run: async (prompt) => {
      const task = prompt ?? opts.task;
      if (!task) throw new Error('run() needs a task prompt');
      return new Session(task === opts.task ? config : (await buildHarness(spec, { ...opts, task, env })).config).run(task);
    },
    dispose: async () => env.dispose(),
  };

  if (spec.outerLoop) {
    const ol = spec.outerLoop;
    built.runLoop = async () => {
      const tasks = 'markdown' in ol.tasks ? markdownTaskSource(ol.tasks.markdown, env) : 'features' in ol.tasks ? featureListTaskSource(ol.tasks.features, env) : undefined;
      const prompt = ol.promptFiles ? defaultEpisodePrompt({ planFile: ol.promptFiles.plan, specFiles: ol.promptFiles.specs, opsFile: ol.promptFiles.ops }) : (e: { task: { title: string } | null; findings?: string }) => `${opts.task ?? spec.description ?? ''}\n\n${e.task ? `Current task: ${e.task.title}` : ''}${e.findings ? `\n\n<previous-attempt-feedback>\n${e.findings}\n</previous-attempt-feedback>` : ''}`;
      return runOuterLoop({
        env,
        tasks,
        budget: pool,
        maxEpisodes: ol.maxEpisodes,
        parkAfter: ol.parkAfter,
        maxConsecutiveFailures: ol.maxConsecutiveFailures,
        taskVerifiers: ol.taskVerifiers?.map((n) => ctx.verifier(n)),
        goalVerifiers: ol.goalVerifiers?.map((n) => ctx.verifier(n)),
        integrity: ol.integrity?.map((n) => ctx.verifier(n)),
        git: ol.git,
        killFile: ol.killFile,
        sinks,
        prompt: prompt as any,
        // Fresh components per episode: stateful plugins (stuck detector, goal tracker, stop gate) must not leak across episodes.
        // (telemetry sinks are attached once by the outer loop, not per episode)
        session: async (e) => (await buildHarness({ ...spec, outerLoop: undefined, limits: undefined, telemetry: {} }, { ...opts, task: (prompt as any)(e), env, sinks: [] })).config,
      });
    };
  }
  return built;
}

function mergeProviderOptions(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a, ...b };
  const betas = [...new Set([...((a.betas as string[]) ?? []), ...((b.betas as string[]) ?? [])])];
  if (betas.length) out.betas = betas;
  return out;
}

export function describeHarness(h: BuiltHarness): string {
  const c = h.config;
  const lines = [
    `# Harness: ${h.spec.name}${h.spec.blueprint ? ` (blueprint: ${h.spec.blueprint})` : ''}`,
    h.spec.description ? `\n${h.spec.description}\n` : '',
    `- Model: ${h.spec.model.provider}/${c.model}${h.spec.model.utilityModel ? ` (utility: ${h.spec.model.utilityModel})` : ''} — profile ${h.profile.id}`,
    `- Environment: ${h.env.kind} — ${h.env.describe?.() ?? h.env.cwd}`,
    `- Tools (${c.tools?.length ?? 0}): ${(c.tools ?? []).map((t) => t.name).join(', ')}`,
    `- Components: ${h.components.join(', ') || 'none'}`,
    `- Verifiers: ${[...h.verifiers.keys()].join(', ') || 'none'}`,
    `- Context: ${c.context?.name ?? (c.providerOptions ? 'provider-native' : 'none')}`,
    `- Permissions: ${h.spec.permissions ? `${h.spec.permissions.mode}${h.spec.permissions.approver ? ` (approver: ${h.spec.permissions.approver})` : ''}` : 'no resolver (ask → deny)'}`,
    `- Limits: ${JSON.stringify(h.spec.limits ?? {})}; maxTurns ${c.maxTurns}`,
    h.spec.outerLoop ? `- Outer loop: ${JSON.stringify(h.spec.outerLoop.tasks)}; maxEpisodes ${h.spec.outerLoop.maxEpisodes ?? 50}` : '',
    `\n## System prompt (frozen per epoch; plugin sections appended)\n\n${typeof c.system === 'string' ? c.system : JSON.stringify(c.system)}`,
  ];
  const sections = (c.plugins ?? []).flatMap((p) => p.systemSections ?? []);
  if (sections.length) lines.push(`\n## Plugin system sections\n\n${sections.map((s) => `### ${s.id}\n${s.text}`).join('\n\n')}`);
  return lines.filter(Boolean).join('\n');
}
