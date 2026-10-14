/**
 * Registry entries for the orchestration, telemetry, guardrails and integrations
 * modules. Kept separate from registry.ts so the core registry stays small and
 * each area can evolve independently.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { AgentEvent } from '../core/types.ts';
import { registerComponent } from './registry.ts';
import { subagentTool, type SubagentDefinition } from '../orchestration/subagent.ts';
import { consoleSink, MetricsCollector, otelSink, otlpHttpExporter, renderRunReport } from '../telemetry/index.ts';
import { EVALUATOR_SKEPTICISM } from '../prompts/library.ts';
import { connectMcpServers, instructionsPlugin, memoryPlugin, notesTool, skillsPlugin, thinkTool, webFetchTool } from '../integrations/index.ts';
import { registerTool } from './tool-registry.ts';

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

registerTool('web_fetch', () => [webFetchTool()]);
registerTool('think', () => [thinkTool()]);
registerTool('notes', () => [notesTool()]);

registerComponent({
  name: 'integrations/mcp',
  category: 'integrations',
  summary: 'Connects MCP servers (stdio or streamable HTTP; 2025-06-18 → 2026-07-28 protocol) before the session starts and exposes their tools with allow/deny filters; untrusted servers get cautious annotations, and tools that change after list_changed are blocked.',
  whenToUse: 'The task needs capabilities that exist as MCP servers (issue trackers, databases, browsers, internal APIs).',
  avoidWhen: 'Large tool catalogs you do not need (definitions cost tokens on every call; filter with allow).',
  evidence: 'MCP tool poisoning / rug pulls (Invariant Labs); Playwright MCP alone ≈13.7K tokens of definitions (Zechner).',
  overhead: 'moderate',
  options: { servers: '{ name: {command,args,env} | {url,headers}, trusted?, allow?, deny? }' },
  build: async (o) => {
    const conn = await connectMcpServers({ servers: o.servers ?? {} });
    const failed = Object.entries(conn.errors);
    if (failed.length) process.stderr.write(`[harness-forge] MCP servers failed to connect: ${failed.map(([n, e]) => `${n} (${e.message})`).join(', ')}\n`);
    return { tools: conn.tools };
  },
});

registerComponent({
  name: 'integrations/skills',
  category: 'integrations',
  summary: 'Agent Skills (SKILL.md) with progressive disclosure: budgeted name/description listing in the prompt, `skill` tool loads bodies and bundled files on demand.',
  whenToUse: 'Reusable procedures or domain knowledge too long to put in the system prompt.',
  evidence: 'Agent Skills standard adopted by Claude Code, Codex, Gemini CLI, opencode, Cursor; listings budgeted at ~1% of context.',
  overhead: 'low',
  options: { dirs: 'skill directories (relative to workspace)', budgetChars: 'default 8000' },
  build: (o, ctx) => ({ plugins: [skillsPlugin({ ...o, dirs: ((Array.isArray(o.dirs) ? o.dirs : [o.dirs ?? '.harness/skills']) as string[]).map((d) => path.resolve(ctx.env.cwd, d)) })] }),
});

registerComponent({
  name: 'integrations/instructions',
  category: 'integrations',
  summary: 'Hierarchical AGENTS.md / CLAUDE.md / GEMINI.md loading (root-first, byte budget, @imports) plus path-scoped rules injected when matching files are first read.',
  whenToUse: 'Working in repositories that document conventions and commands for agents.',
  avoidWhen: 'Untrusted third-party repositories in autonomous runs (instruction files are attacker-controlled input) — set untrusted:true or omit.',
  evidence: 'OpenAI: ~100-line AGENTS.md as a map; Claude Code <200 lines guidance; instruction files as injection vector (research/07).',
  overhead: 'low',
  options: { names: 'default [AGENTS.md, CLAUDE.md, GEMINI.md]', maxBytes: 'default 32 KiB', untrusted: 'mark contents as untrusted' },
  build: (o, ctx) => ({ plugins: [instructionsPlugin({ ...o, cwd: ctx.env.cwd })] }),
});

registerComponent({
  name: 'integrations/memory',
  category: 'integrations',
  summary: 'File-based long-term memory: MEMORY.md index in the prompt + typed topic files, with a memory tool (or Anthropic memory_20250818 command set) jailed to the memory dir.',
  whenToUse: 'Agents that recur over sessions and should retain user preferences, feedback and project facts.',
  avoidWhen: 'One-off tasks; storing what the repo already records.',
  evidence: 'Claude Code auto-memory; Anthropic memory tool; ACE context-collapse warning (itemized updates, not monolithic rewrites).',
  overhead: 'low',
  options: { dir: "default '.harness/memory'", scope: 'label', commandSet: "'neutral' | 'anthropic'", readOnly: 'default false' },
  build: (o, ctx) => ({ plugins: [memoryPlugin({ ...o, dir: path.resolve(ctx.env.cwd, o.dir ?? '.harness/memory') })] }),
});

// ---------------------------------------------------------------------------
// Guardrails
// ---------------------------------------------------------------------------

registerComponent({
  name: 'guardrails/permission-rules',
  category: 'guardrails',
  summary: 'Claude-Code-compatible allow/ask/deny/forbid rules (Bash(npm test *), Edit(src/**), Read(~/.ssh/**), WebFetch(domain:x), mcp__server__*), shell-aware (allow must cover every subcommand; deny matches any), with embedded rule tests validated at load.',
  whenToUse: 'Any harness with shell/file/network tools where some actions must be denied or need approval.',
  avoidWhen: 'Treating rules as a security boundary — pair with an OS sandbox (rules match command text, not effects).',
  evidence: 'Claude Code permission semantics; Codex execpolicy match/not_match tests; research/07 §4.',
  overhead: 'none',
  options: { allow: 'rule list', ask: 'rule list', deny: 'rule list', forbid: 'rule list (never overridable)', defaultDecision: "'allow' | 'ask' | 'deny' (default 'ask')", mode: "'default' | 'acceptEdits' | 'plan' | 'dontAsk' | 'autonomous'" },
  build: async (o, ctx) => {
    const { permissionRules } = await import('../guardrails/index.ts');
    return { plugins: [permissionRules({ home: undefined, ...o, testCwd: ctx.env.cwd } as any)] };
  },
});

registerComponent({
  name: 'guardrails/dangerous-commands',
  category: 'guardrails',
  summary: 'Deterministic shell analysis (compound commands, $(), bash -c, xargs, find -exec, wrappers) against the auto-mode hard-deny catalog: curl|sh, force push, reset --hard, critical-path rm, metadata endpoints, reverse shells, --no-verify, credential printing; unparseable → ask.',
  whenToUse: 'Every harness with a bash tool that runs unattended.',
  evidence: 'Claude Code auto mode default block catalog; research/07 §4.4.',
  overhead: 'none',
  options: { block: 'labels to deny', ask: 'labels to ask', unparseable: "'ask' | 'deny' | 'allow'" },
  build: async (o) => {
    const { dangerousCommandGuard } = await import('../guardrails/index.ts');
    return { plugins: [dangerousCommandGuard(o)] };
  },
});

registerComponent({
  name: 'guardrails/secrets',
  category: 'guardrails',
  summary: 'Redacts secrets (API keys, tokens, private keys, JWTs, env-var values) from tool results and model output before they enter the transcript or logs.',
  whenToUse: 'Agents that can read env files, configs, logs or CI output; any run whose journal is shared.',
  evidence: 'Auto mode blocks printing live credentials; LangChain PII middleware; research/07 §4.5.',
  overhead: 'none',
  options: { scope: "['tool.result','model.response']", envVars: 'names or map of env vars whose values are redacted' },
  build: async (o) => {
    const { secretRedactor } = await import('../guardrails/index.ts');
    return { plugins: [secretRedactor(o)] };
  },
});

registerComponent({
  name: 'guardrails/rule-of-two',
  category: 'guardrails',
  summary: 'Tracks [A] untrusted input, [B] sensitive access, [C] external effects per session; denies (or asks) calls that would combine all three, and spotlights untrusted tool output as data, not instructions.',
  whenToUse: 'Agents that read web pages, issues, emails or third-party content AND have secrets or side-effect tools.',
  avoidWhen: 'Fully trusted inputs (it will block legitimate flows that combine the three legs).',
  evidence: 'Willison lethal trifecta; Meta Agents Rule of Two; adaptive attacks broke 12/12 detection defenses (arXiv 2510.09023).',
  overhead: 'none',
  options: { sensitiveTools: '', sensitivePaths: '', untrustedTools: '', externalTools: '', onViolation: "'deny' | 'ask'", spotlight: 'default true' },
  build: async (o) => {
    const { ruleOfTwo } = await import('../guardrails/index.ts');
    return { plugins: [ruleOfTwo(o)] };
  },
});

registerComponent({
  name: 'guardrails/action-monitor',
  category: 'guardrails',
  summary: 'Trusted monitoring: a (cheaper) model scores risky actions reasoning-blind (task + action only) within an audit budget, and denies or flags suspicious ones.',
  whenToUse: 'High-stakes unattended runs where deterministic rules leave gray areas.',
  avoidWhen: 'As the only defense — monitors miss things (auto mode 17% FNR on real overeager actions).',
  evidence: 'AI control trusted monitoring 62% safety / 97% usefulness; Claude Code auto mode reasoning-blind classifier.',
  overhead: 'moderate',
  options: { threshold: '0..1 suspicion to act', auditBudget: 'max scored actions', mode: "'deny' | 'flag'" },
  build: async (o, ctx) => {
    const { actionMonitor } = await import('../guardrails/index.ts');
    return { plugins: [actionMonitor({ provider: ctx.utility.provider, model: ctx.utility.model, ...o })] };
  },
});

registerComponent({
  name: 'guardrails/claude-hooks',
  category: 'guardrails',
  summary: 'Runs hooks written for Claude Code (settings.json "hooks" block: PreToolUse/PostToolUse/Stop/UserPromptSubmit/SessionStart/…, JSON stdin, exit 2 = block) inside harness-forge sessions.',
  whenToUse: 'Reusing an existing Claude Code hook library (or overlay hook scripts) in a standalone harness.',
  overhead: 'low',
  options: { settings: 'path to settings.json or the object', timeoutMs: 'per hook' },
  build: async (o, ctx) => {
    const { loadClaudeSettingsHooks } = await import('../guardrails/index.ts');
    const { readFileSync } = await import('node:fs');
    // A guardrail that silently installs nothing is worse than a build error.
    if (o.settings === undefined || o.settings === null || o.settings === '') throw new Error('guardrails/claude-hooks: the `settings` option is required (a settings.json path or the settings object)');
    const settings = typeof o.settings === 'string' ? readFileSync(path.resolve(ctx.env.cwd, o.settings), 'utf8') : o.settings;
    return { hooks: loadClaudeSettingsHooks(settings, { onSkip: (m) => process.stderr.write(`[harness-forge] claude hook skipped: ${m}\n`) }) };
  },
});

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const SUBAGENT_PRESETS: Record<string, SubagentDefinition[]> = {
  'readonly-explorers': [
    {
      name: 'explorer',
      description: 'Read-only investigator for broad searches across many files or sources. Give it a focused question; it returns findings with file:line evidence. Run several in parallel for independent questions.',
      system: 'You investigate and report; you never modify anything. Search broadly, verify by reading the actual code or sources, and report concrete evidence.',
      tools: 'inherit',
      readOnly: true,
      maxTurns: 60,
    },
  ],
  reviewer: [
    {
      name: 'reviewer',
      description: 'Fresh-context skeptical reviewer. Give it what was supposed to be done; it inspects the actual changes and reports concrete problems.',
      system: `${EVALUATOR_SKEPTICISM.text}\nReport only real issues with file:line, why it is wrong, and how it fails. If nothing is wrong, say so.`,
      tools: 'inherit',
      readOnly: true,
      maxTurns: 60,
    },
  ],
  'isolated-workers': [
    {
      name: 'worker',
      description: 'Implements a well-specified, independent change in an isolated copy of the workspace (git worktree). Returns a summary and where the changes live; you decide whether to adopt them.',
      system: 'You implement exactly the delegated change in your isolated workspace, verify it, and report what changed and how you verified it.',
      tools: 'inherit',
      isolation: 'fork',
      maxTurns: 120,
    },
  ],
};

registerComponent({
  name: 'orchestration/subagents',
  category: 'orchestration',
  summary: 'Gives the agent a `task` tool to delegate to subagents with fresh contexts (read-only explorers, a skeptical reviewer, or isolated worktree workers); condensed results, shared budget, depth/concurrency limits.',
  whenToUse: 'Wide read-only investigation (explorers), independent verification (reviewer), or separable changes in isolated worktrees (workers).',
  avoidWhen: 'Small tasks (a handful of tool calls) or tightly coupled writes — multi-agent hurts sequential work and multiplies tokens (~15× for research fan-out).',
  evidence: 'Anthropic multi-agent research +90.2% on breadth tasks; Cognition: writes stay single-threaded, clean-context reviewers find ~2 bugs/PR; arXiv 2512.08296: −39–70% on sequential planning.',
  overhead: 'high',
  options: { preset: "'readonly-explorers' | 'reviewer' | 'isolated-workers' (combine with a list)", agents: 'custom SubagentDefinition-like objects (system/description/readOnly/isolation/model)', maxDepth: 'default 2', maxConcurrency: 'default 8' },
  build: (o) => {
    const presets: string[] = Array.isArray(o.preset) ? o.preset : o.preset ? [o.preset] : ['readonly-explorers'];
    const defs: SubagentDefinition[] = [...presets.flatMap((p) => SUBAGENT_PRESETS[p] ?? []), ...((o.agents as Array<Partial<SubagentDefinition>> | undefined) ?? []).map((a) => ({ ...a, tools: a.tools ?? 'inherit' }) as SubagentDefinition)];
    if (!defs.length) throw new Error(`orchestration/subagents: unknown preset(s) ${presets.join(', ')}`);
    return { tools: [subagentTool(defs, { maxDepth: o.maxDepth, maxConcurrency: o.maxConcurrency })] };
  },
});

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

registerComponent({
  name: 'telemetry/console',
  category: 'telemetry',
  summary: 'Live compact console rendering of turns, tool calls, hook decisions, compactions, budget and final summary (cost, tokens, cache hit rate).',
  whenToUse: 'Interactive runs and pilots (spec.telemetry.console enables it automatically).',
  overhead: 'none',
  options: { verbose: 'stream model text deltas' },
  build: (o) => ({ sinks: [consoleSink({ verbose: o.verbose })] }),
});

registerComponent({
  name: 'telemetry/otel',
  category: 'telemetry',
  summary: 'OpenTelemetry GenAI spans (invoke_agent → chat → execute_tool) exported over OTLP/HTTP JSON in the background; never blocks or breaks the run.',
  whenToUse: 'Fleet runs where traces go to Langfuse/Phoenix/Honeycomb/Datadog or any OTLP collector.',
  evidence: 'OTel GenAI semantic conventions (Development status — pinned attribute names); LibreChat #15740 shows why exporters must never break runs.',
  overhead: 'none',
  options: { endpoint: 'OTLP base URL, e.g. http://localhost:4318', headers: 'auth headers', serviceName: 'default harness-forge' },
  build: (o) => {
    if (!o.endpoint) throw new Error('telemetry/otel requires `endpoint`');
    const exporter = otlpHttpExporter({ endpoint: o.endpoint, headers: o.headers });
    return { sinks: [otelSink({ exporter, captureContent: o.captureContent ?? false, agentAttributes: o.serviceName ? { 'service.name': o.serviceName } : undefined })] };
  },
});

registerComponent({
  name: 'telemetry/run-report',
  category: 'telemetry',
  summary: 'Writes a Markdown run report (status, cost, cache hit rate, timeline of compactions/verifier failures/stuck recoveries/denials, tool usage, attention-needed list) when the root session ends.',
  whenToUse: 'Unattended runs: the "morning report" a human reads first.',
  overhead: 'none',
  options: { dir: "default '.harness/reports'" },
  build: (o, ctx) => {
    const events: AgentEvent[] = [];
    const metrics = new MetricsCollector();
    const dir = path.resolve(ctx.env.cwd, o.dir ?? '.harness/reports');
    return {
      sinks: [
        metrics.sink,
        (e: AgentEvent) => {
          if (e.type === 'model.delta') return;
          events.push(e);
          if (e.type === 'session.end' && e.agentPath.length === 1) {
            try {
              mkdirSync(dir, { recursive: true });
              writeFileSync(path.join(dir, `${e.sessionId}.md`), renderRunReport(events, { title: `Run report: ${ctx.spec.name}` }));
            } catch {
              /* reports must never break runs */
            }
          }
        },
      ],
    };
  },
});
