/**
 * forge-code: a terminal coding agent assembled from harness-forge components.
 *
 * Everything here is wiring: no loop, tool, guard or context logic of its own. Each component sits behind a
 * flag in `Components` so an ablation can remove it and measure what it was worth (see bench.ts).
 */
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import {
  AnthropicProvider,
  OpenAICompatibleProvider,
  LocalEnvironment,
  fsTools,
  searchTools,
  bashTool,
  backgroundShellTools,
  planningPlugin,
  stopGate,
  commandVerifier,
  stuckDetector,
  budgetGovernor,
  gitCheckpoints,
  escalatingContext,
  contextAwareness,
  emptyTurnGuard,
  editDiagnostics,
  type AgentConfig,
  type Environment,
  type HarnessPlugin,
  type ModelProvider,
  type PermissionResolver,
  type Tool,
} from '../../src/index.ts';
import { permissionRules, dangerousCommandGuard, secretRedactor, type PermissionMode } from '../../src/guardrails/index.ts';
import { instructionsPlugin, skillsPlugin, mcpPlugin, type McpServerConfig } from '../../src/integrations/index.ts';
import { subagentTool } from '../../src/orchestration/index.ts';
import { bestLocalEnvironment } from '../../src/env/index.ts';

export interface Components {
  /** Read-only `explore` subagent behind a `task` tool. */
  subagents: boolean;
  /** todo_write + periodic plan recitation. */
  planning: boolean;
  /** Repetition / error-loop detection with a recovery ladder. */
  stuck: boolean;
  /** mask → summarize → handoff as the window fills. */
  context: boolean;
  /** Permission rules, dangerous-command guard, secret redaction. */
  guardrails: boolean;
  /** AGENTS.md / CLAUDE.md, skills, .mcp.json servers. */
  projectContext: boolean;
  /** Syntax/undefined-name check after every file change, appended to the edit's result. */
  diagnostics: boolean;
  /** Commit checkpoints at each stop (one-shot runs in a git repo). */
  checkpoints: boolean;
}

export const ALL_COMPONENTS: Components = { subagents: true, planning: true, stuck: true, context: true, guardrails: true, projectContext: true, diagnostics: true, checkpoints: false };

export interface ForgeCodeOptions {
  cwd: string;
  model: string;
  /** OpenAI-compatible endpoint (Ollama, mlx_lm.server, vLLM, OpenAI, OpenRouter...). Unset: Anthropic. */
  baseURL?: string;
  apiKey?: string;
  contextWindow?: number;
  /** default: ask before edits and non-read-only commands; acceptEdits: workspace edits allowed; plan: read-only. */
  mode?: PermissionMode;
  /** Permission allow rules, Claude Code syntax: "Bash(npm test)", "Bash(git diff *)", "Edit(src/**)". */
  allow?: string[];
  /** Resolves 'ask' decisions; the REPL prompts the user. Without one, asks are denied with a reason. */
  approve?: PermissionResolver;
  /** Run tools in the OS sandbox (Seatbelt on macOS, bubblewrap on Linux): writes confined to cwd. */
  sandbox?: boolean;
  /** Network inside the sandbox: package registries only (default), none, or all. */
  network?: 'packages' | 'none' | 'all';
  /** Command that must pass before the agent may finish (e.g. "npm test"). */
  verify?: string;
  maxCostUsd?: number;
  maxOutputTokens?: number;
  maxTurns?: number;
  /** Cap on tool output kept in context; the rest is spilled to a file the agent can page through. */
  maxResultChars?: number;
  components?: Partial<Components>;
  /** Extra system prompt text (appended). */
  appendSystem?: string;
  env?: Environment;
  provider?: ModelProvider;
}

export const SYSTEM = `You are forge-code, a coding agent working in the user's repository through tools.

How to work:
- Investigate before changing anything: list, search and read the relevant code. Do not guess file contents or APIs.
- Make focused changes that solve the actual problem. Match the surrounding code's style. Don't refactor unrelated code.
- Verify your work by running it: the project's tests, a build, a type check, or a small script. Read failures and fix the cause.
- Never weaken or delete tests to make them pass, and never special-case test inputs.
- Use the todo list for work with several steps. Delegate broad code searches to the explore agent when it would flood your context.
- When you are done, reply with a short summary of what you changed and how you verified it. If you could not finish, say exactly what is left and why.`;

/** Package registries reachable from the sandbox by default, so the agent can install what it needs. */
export const PACKAGE_HOSTS = ['pypi.org', 'files.pythonhosted.org', 'registry.npmjs.org', 'registry.yarnpkg.com', 'crates.io', 'static.crates.io', 'index.crates.io', 'proxy.golang.org', 'sum.golang.org'];

const EXPLORE_SYSTEM = `You are a code search agent. Find what was asked for with search and read tools, then answer concisely with file paths, line numbers and the key facts. Do not modify anything.`;

export interface ForgeCode {
  config: AgentConfig;
  /** Human-readable list of what was wired, for the banner. */
  wired: string[];
  /** Non-fatal problems (skill files that failed to parse, sandbox fallback, MCP config errors). */
  warnings: string[];
}

export async function forgeCode(o: ForgeCodeOptions): Promise<ForgeCode> {
  const c = { ...ALL_COMPONENTS, ...o.components };
  const wired: string[] = [];
  const warnings: string[] = [];
  const cwd = path.resolve(o.cwd);

  const provider =
    o.provider ??
    (o.baseURL
      ? new OpenAICompatibleProvider({ baseURL: o.baseURL, apiKey: o.apiKey ?? process.env.OPENAI_API_KEY ?? 'none', name: new URL(o.baseURL).hostname, stream: true, ...(o.contextWindow ? { capabilities: { contextWindow: o.contextWindow } } : {}) })
      : new AnthropicProvider({ apiKey: o.apiKey }));

  let env = o.env;
  if (!env && o.sandbox) {
    const net = o.network ?? 'packages';
    const network = net === 'packages' ? { mode: 'allowlist' as const, allow: PACKAGE_HOSTS } : { mode: net };
    const best = await bestLocalEnvironment({ cwd, policy: { network }, onWarning: (m) => warnings.push(m) });
    env = best.env;
    wired.push(`sandbox:${best.kind}${net === 'none' ? '' : `+net:${net}`}`);
  }
  env ??= new LocalEnvironment({ cwd });
  // The sandbox's own account of what is allowed (writable paths, $TMPDIR, no network), so the agent
  // doesn't spend turns discovering it by failing.
  const envNote =
    o.sandbox && 'describe' in env && typeof env.describe === 'function'
      ? `Environment:\n${(env as { describe(): string }).describe()}${(o.network ?? 'packages') === 'packages' ? '\nPackage registries are reachable: install Python packages into a virtualenv in the workspace (python3 -m venv .venv && .venv/bin/pip install ...), npm packages with npm install. If something you need cannot be installed, say so; never substitute made-up values.' : ''}`
      : '';

  // Existing files change through edit/multi_edit (reviewable diffs); write is for new or small files.
  const tools: Tool[] = [...fsTools({ maxOverwriteLines: 60 }), ...searchTools(), bashTool(), ...backgroundShellTools()];
  // A reply with no text (the answer left in the model's reasoning) is sent back once more instead of accepted.
  const plugins: HarnessPlugin[] = [contextAwareness(), emptyTurnGuard({ minChars: 1 })];

  if (c.planning) {
    plugins.push(planningPlugin()); // brings todo_write
    wired.push('planning');
  }
  if (c.subagents) {
    tools.push(
      subagentTool([{ name: 'explore', description: 'Read-only code search: finds where things are defined/used and summarizes them. Use for broad searches.', system: EXPLORE_SYSTEM, tools: [...fsTools(), ...searchTools()], readOnly: true, maxTurns: 25 }], { maxResultTokens: 1500 }),
    );
    wired.push('subagents');
  }
  if (c.guardrails) {
    // The verify command is part of the task; inside an OS sandbox any command is contained, so none needs asking.
    const allow = [...(o.allow ?? []), ...(o.verify ? [`Bash(${o.verify})`] : []), ...(o.sandbox ? ['Bash'] : [])];
    plugins.push(permissionRules({ mode: o.mode ?? 'default', allow, readOnlyAutoAllow: true, defaultDecision: 'ask' }));
    plugins.push(dangerousCommandGuard());
    plugins.push(secretRedactor());
    wired.push(`guardrails:${o.mode ?? 'default'}`);
  }
  if (c.projectContext) {
    const instr = instructionsPlugin({ cwd });
    if (instr.current().files.length) wired.push(`instructions:${instr.current().files.map((f) => path.relative(cwd, f.path) || f.path).join(',')}`);
    plugins.push(instr);
    const skillDirs = ['.claude/skills', '.agents/skills'].map((d) => path.join(cwd, d)).filter((d) => existsSync(d));
    if (skillDirs.length) {
      const sk = skillsPlugin({ dirs: skillDirs });
      warnings.push(...sk.warnings);
      if (sk.skills.length) {
        plugins.push(sk);
        wired.push(`skills:${sk.skills.length}`);
      }
    }
    const mcpFile = path.join(cwd, '.mcp.json');
    if (existsSync(mcpFile)) {
      try {
        const servers = (JSON.parse(readFileSync(mcpFile, 'utf8')) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers ?? {};
        if (Object.keys(servers).length) {
          plugins.push(mcpPlugin({ servers }));
          wired.push(`mcp:${Object.keys(servers).join(',')}`);
        }
      } catch (e) {
        warnings.push(`.mcp.json: ${(e as Error).message}`);
      }
    }
  }
  if (c.diagnostics) {
    plugins.push(editDiagnostics());
    wired.push('diagnostics');
  }
  if (c.stuck) {
    plugins.push(stuckDetector());
    wired.push('stuck-detector');
  }
  if (o.verify) {
    plugins.push(stopGate({ verifiers: [commandVerifier({ command: o.verify, timeoutMs: 10 * 60_000 })], maxBlocks: 4 }));
    wired.push(`verify:${o.verify}`);
  }
  if (o.maxCostUsd || o.maxOutputTokens) {
    plugins.push(budgetGovernor({ maxCostUsd: o.maxCostUsd, maxOutputTokens: o.maxOutputTokens }));
    wired.push('budget');
  }
  if (c.checkpoints) {
    plugins.push(gitCheckpoints({ on: ['stop'], messagePrefix: 'forge-code' }));
    wired.push('checkpoints');
  }
  let context: AgentConfig['context'];
  if (c.context) {
    const ec = escalatingContext();
    context = ec.strategy;
    plugins.push(...ec.plugins);
    wired.push('context');
  }

  const config: AgentConfig = {
    name: 'forge-code',
    provider,
    model: o.model,
    system: [SYSTEM, envNote, o.appendSystem].filter(Boolean).join('\n\n'),
    env,
    tools,
    plugins,
    context,
    permissions: o.approve ?? denyResolver,
    maxTurns: o.maxTurns ?? 100,
    toolExecution: { maxResultChars: o.maxResultChars ?? 20_000 },
  };
  return { config, wired, warnings };
}

/** Without a human, an 'ask' becomes a denial the model can read and route around. */
const denyResolver: PermissionResolver = async (call, reason) => ({ decision: 'deny', reason: `not approved (no one to ask): ${reason}` });
