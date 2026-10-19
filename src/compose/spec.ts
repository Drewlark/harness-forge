/**
 * HarnessSpec — a JSON-serializable description of a harness.
 *
 * Specs are the unit that blueprints produce, the CLI runs, the skill writes,
 * evals compare, and optimizers edit. Everything in a spec resolves to concrete
 * components through the registry (src/compose/registry.ts), so a spec is also
 * an auditable "execution plan": print it, diff it, version it.
 */
import type { Effort } from '../core/types.ts';

export interface ComponentRef {
  /** Registry name, e.g. "autonomy/stop-gate". */
  use: string;
  with?: Record<string, unknown>;
  /** Disable without deleting (for ablations). */
  enabled?: boolean;
}

export type VerifierSpec =
  | { name: string; command: string; timeoutMs?: number; hint?: string }
  | { name: string; judge: { rubric: string; model?: string; threshold?: number } }
  | { name: string; files: { mustExist?: string[]; mustNotExist?: string[]; contains?: Array<{ path: string; pattern: string }> } }
  | { name: string; todos: true }
  | { name: string; diffIntegrity: true };

export interface HarnessSpec {
  name: string;
  description?: string;
  /** Blueprint this spec was derived from (informational). */
  blueprint?: string;
  model: {
    provider: 'anthropic' | 'openai-compatible' | 'scripted';
    model: string;
    baseURL?: string;
    /** Environment variable holding the API key (never the key itself). */
    apiKeyEnv?: string;
    effort?: Effort;
    maxTokens?: number;
    /** Cheaper model for side calls (judges, approvers, summaries, loop judge). */
    utilityModel?: string;
    /**
     * Stream responses (openai-compatible only). Defaults to true for local servers (localhost,
     * 127.0.0.1, *.local, private addresses), false otherwise. Without streaming, a server such as
     * Ollama sends no response headers until generation ends, and Node's fetch gives up after 300 s
     * of waiting for headers — every slow local turn fails, and the SDK retries it from scratch.
     */
    stream?: boolean;
    /** Model profile id override (see compose/profiles.ts). */
    profile?: string;
    /**
     * Context window the server actually serves, in tokens. Context strategies size their
     * mask/compact/hard thresholds from it. Set it for local servers (Ollama, LM Studio,
     * vLLM) whose window is smaller than the openai-compatible default of 128k, or
     * requests overflow and the server silently drops the oldest messages.
     * openai-compatible only.
     */
    contextWindow?: number;
    /**
     * Wall-clock limit for one model call (providers/resilience). The 15-minute default suits
     * hosted APIs; a dense model on a laptop at ~10 tok/s needs longer for long thinking turns.
     */
    callTimeoutMs?: number;
  };
  environment: {
    kind: 'local' | 'memory' | 'seatbelt' | 'bwrap' | 'docker' | 'worktree' | 'auto';
    cwd?: string;
    /** Network policy for sandboxed kinds. */
    network?: 'none' | 'all' | { allow: string[] };
    /** Extra writable roots for sandboxed kinds. */
    writable?: string[];
    image?: string;
  };
  tools: { preset: 'coding' | 'readonly' | 'research' | 'minimal' | 'none'; add?: string[]; remove?: string[] };
  /** Base system prompt (role / task framing). Snippet ids from prompts/library.ts are appended. */
  system?: string;
  prompts?: string[];
  verifiers?: VerifierSpec[];
  components: ComponentRef[];
  context?: {
    strategy: 'none' | 'mask' | 'summarize' | 'handoff' | 'escalating' | 'sliding' | 'anthropic-native';
    with?: Record<string, unknown>;
    /**
     * Prompt-cache TTL in seconds (e.g. 300, or 3600 for Anthropic's extended cache). When set,
     * the strategy takes reversible steps early whenever the cache has already expired.
     */
    cacheTtlSeconds?: number;
  };
  permissions?: {
    mode: 'autonomous' | 'interactive' | 'plan' | 'bypass';
    /** How 'ask' decisions resolve when no human is present. */
    approver?: 'deny' | 'model';
    rules?: { allow?: string[]; ask?: string[]; deny?: string[]; forbid?: string[] };
  };
  limits?: { maxTurns?: number; maxCostUsd?: number; maxWallClockMinutes?: number; maxToolCalls?: number; maxTokens?: number };
  telemetry?: { journal?: string; console?: boolean | 'verbose'; otlpEndpoint?: string };
  /** When present, the harness runs as an outer loop of fresh-context episodes. */
  outerLoop?: {
    tasks: { markdown: string } | { features: string } | { objective: true };
    maxEpisodes?: number;
    parkAfter?: number;
    maxConsecutiveFailures?: number;
    taskVerifiers?: string[]; // names from `verifiers`
    goalVerifiers?: string[];
    integrity?: string[];
    git?: { commit?: boolean; rollbackOnIntegrityFailure?: boolean; tagGreen?: string };
    killFile?: string;
    promptFiles?: { plan: string; specs?: string[]; ops?: string };
  };
  maxTurns?: number;
}

export function validateSpec(spec: HarnessSpec): string[] {
  const problems: string[] = [];
  if (!spec.name) problems.push('name is required');
  if (!spec.model?.model) problems.push('model.model is required');
  if (spec.context?.cacheTtlSeconds !== undefined && !(Number.isFinite(spec.context.cacheTtlSeconds) && spec.context.cacheTtlSeconds > 0)) problems.push('context.cacheTtlSeconds must be a positive number');
  if (!['anthropic', 'openai-compatible', 'scripted'].includes(spec.model?.provider)) problems.push(`unknown model.provider ${spec.model?.provider}`);
  if (spec.model?.contextWindow !== undefined) {
    if (!Number.isInteger(spec.model.contextWindow) || spec.model.contextWindow < 1024) problems.push('model.contextWindow must be an integer ≥ 1024');
    else if (spec.model.provider !== 'openai-compatible') problems.push('model.contextWindow is only supported for provider openai-compatible');
  }
  if (spec.model?.callTimeoutMs !== undefined && !(Number.isFinite(spec.model.callTimeoutMs) && spec.model.callTimeoutMs >= 1000)) problems.push('model.callTimeoutMs must be a number ≥ 1000');
  if (!spec.environment?.kind) problems.push('environment.kind is required');
  if (!spec.tools?.preset) problems.push('tools.preset is required');
  const names = new Set((spec.verifiers ?? []).map((v) => v.name));
  for (const k of ['taskVerifiers', 'goalVerifiers', 'integrity'] as const) {
    for (const n of spec.outerLoop?.[k] ?? []) if (!names.has(n)) problems.push(`outerLoop.${k} references unknown verifier "${n}"`);
  }
  for (const c of spec.components ?? []) if (!c.use) problems.push('component without "use"');
  return problems;
}

/** A partial spec whose `permissions` may also be partial (merged field-by-field into the base). */
export type SpecPatch = Omit<Partial<HarnessSpec>, 'permissions'> & { permissions?: Partial<NonNullable<HarnessSpec['permissions']>> };

/** Deep-merge helper for spec customization (arrays of components are concatenated and de-duplicated by `use`). */
export function mergeSpec(base: HarnessSpec, patch: SpecPatch): HarnessSpec {
  const out: HarnessSpec = { ...base, ...patch } as HarnessSpec;
  out.model = { ...base.model, ...(patch.model ?? {}) };
  out.environment = { ...base.environment, ...(patch.environment ?? {}) };
  out.tools = { ...base.tools, ...(patch.tools ?? {}) };
  out.limits = { ...(base.limits ?? {}), ...(patch.limits ?? {}) };
  out.telemetry = { ...(base.telemetry ?? {}), ...(patch.telemetry ?? {}) };
  if (patch.permissions) {
    const rules = base.permissions?.rules || patch.permissions.rules ? { ...base.permissions?.rules, ...patch.permissions.rules } : undefined;
    out.permissions = { ...base.permissions, ...patch.permissions, ...(rules ? { rules } : {}) } as HarnessSpec['permissions'];
  }
  if (patch.components) {
    const byUse = new Map(base.components.map((c) => [c.use, c]));
    for (const c of patch.components) byUse.set(c.use, { ...byUse.get(c.use), ...c, with: { ...(byUse.get(c.use)?.with ?? {}), ...(c.with ?? {}) } });
    out.components = [...byUse.values()];
  }
  if (patch.verifiers) {
    const byName = new Map((base.verifiers ?? []).map((v) => [v.name, v]));
    for (const v of patch.verifiers) byName.set(v.name, v);
    out.verifiers = [...byName.values()];
  }
  return out;
}
