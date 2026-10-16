/**
 * Permission rules — a deterministic policy engine with Claude-Code-compatible rule
 * syntax, embedded rule tests, and permission modes.
 *
 * Evidence (research/07 §4.1, §4.2):
 *  - Claude Code rules: `Tool` or `Tool(specifier)`; `Bash(npm run *)` where `*` matches
 *    any text and a trailing ` *` (or `:*`) also matches the bare command; shell-aware:
 *    allow rules must match EVERY subcommand, deny/ask match ANY (incl. `$()`);
 *    `Read(path)`/`Edit(path)` gitignore-style globs (Edit covers all write tools,
 *    Read-deny also blocks writes); `WebFetch(domain:host)`; `mcp__server__tool`
 *    (allow globs must anchor a literal server); `Tool(param:value)` only in deny/ask;
 *    unparseable or >10,000-char commands always prompt; critical-path removals can
 *    never be approved; protected paths (.git, .claude, .vscode, .husky, rc files,
 *    .npmrc, .mcp.json) are never auto-approved.
 *  - Codex execpolicy: `forbidden` decision and load-time `match`/`not_match` rule tests
 *    ("policy rules with embedded tests is worth stealing").
 *  - Pipeline: critical-path breaker → forbid → deny → (plan mode) → ask → unparseable →
 *    allow (+ intrinsic read-only approvals, acceptEdits) → default.
 *
 * Decisions: allow | ask | deny | forbid. `forbid` is emitted as a policy-tier `deny`
 * with a "[forbidden]" reason. It is non-overridable *because* the HookBus makes a
 * policy-tier deny sticky: no later hook, permission resolver or mode can loosen it.
 * `ask`, by contrast, CAN currently be overwritten by a later hook returning `allow`
 * (bus folding is last-writer-wins for non-terminal decisions); guardrail components
 * consult the decision ledger to avoid that, and a core lattice fold is requested.
 *
 * Modes (session.state `guardrails.permissionMode`, see setPermissionMode):
 *  default      rules as written; unmatched calls → defaultDecision
 *  plan         only read-only tools/commands (plus `planModeTools`); everything else denied
 *  acceptEdits  file edits inside the workspace (outside protected paths) auto-allowed
 *  dontAsk      every `ask` becomes `deny` (CI mode)
 *  autonomous   `ask` goes to `resolver` inline if given (else to the session's
 *               PermissionResolver); broad code-execution allow rules (`Bash`, `Bash(*)`,
 *               `Bash(python*)`, package-manager `run`, `Agent`) are suspended, as in
 *               Claude Code auto mode.
 */
import path from 'node:path/posix';
import type { HarnessPlugin, PermissionResolver, SessionHandle, Tool, ToolCallInfo } from '../core/types.ts';
import { decisionsFor, emitCustom, hookApproved, recordDecision } from './ledger.ts';
import { compilePathPattern, expandHome, isInside, toolPaths } from './paths.ts';
import { analyzeShellCached, type ShellAnalysis, type SimpleCommand } from './shell.ts';
import { AGENT_NOTES_PATH, gitParts } from './shell-labels.ts';

export type RuleDecision = 'allow' | 'ask' | 'deny' | 'forbid';
export type PermissionMode = 'default' | 'plan' | 'acceptEdits' | 'dontAsk' | 'autonomous';
export type RuleKind = 'shell' | 'read' | 'edit' | 'fetch' | 'tool';

export interface RuleTestCall {
  tool: string;
  input: unknown;
}
export interface RuleTests {
  match?: Array<string | RuleTestCall>;
  notMatch?: Array<string | RuleTestCall>;
}
export interface RuleObject {
  rule: string;
  /** Justification shown to the model when the rule fires. */
  reason?: string;
  tests?: RuleTests;
}
export type RuleInput = string | RuleObject;

export interface ParsedRule {
  source: string;
  decision: RuleDecision;
  tool: string;
  specifier?: string;
  kind: RuleKind;
  reason?: string;
  tests?: RuleTests;
}

/** Claude Code tool names → harness-forge tool names. */
export const DEFAULT_TOOL_ALIASES: Record<string, string[]> = {
  Bash: ['bash', 'bash_background'],
  Read: ['read', 'glob', 'grep', 'ls', 'notebook_read'],
  Edit: ['write', 'edit', 'multi_edit', 'apply_patch', 'notebook_edit'],
  Write: ['write'],
  MultiEdit: ['multi_edit'],
  NotebookEdit: ['notebook_edit'],
  Glob: ['glob'],
  Grep: ['grep'],
  LS: ['ls'],
  WebFetch: ['web_fetch', 'fetch'],
  WebSearch: ['web_search'],
  TodoWrite: ['todo_write'],
  Agent: ['agent', 'task', 'subagent', 'spawn_agent'],
  Task: ['agent', 'task', 'subagent', 'spawn_agent'],
};

const KIND_OF: Record<string, RuleKind> = { Bash: 'shell', Read: 'read', Glob: 'read', Grep: 'read', LS: 'read', Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', WebFetch: 'fetch' };

/** Never auto-approved by acceptEdits / shell allow rules (explicit Edit allow rules still apply). */
export const DEFAULT_PROTECTED_PATHS = ['.git/', '.claude/', '.codex/', '.cursor/', '.vscode/', '.idea/', '.husky/', '.harness/', '.mcp.json', '.npmrc', '.env', '~/.bashrc', '~/.zshrc', '~/.profile', '~/.bash_profile', '~/.zprofile', '~/.gitconfig', '~/.ssh/'];

export class RuleValidationError extends Error {
  details: string[];
  constructor(details: string[]) {
    super(`invalid permission rules:\n${details.map((d) => `  - ${d}`).join('\n')}`);
    this.details = details;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globRe(glob: string): RegExp {
  return new RegExp('^' + glob.split('*').map(escapeRe).join('.*') + '$');
}

export function parseRule(text: string, decision: RuleDecision, aliases: Record<string, string[]> = DEFAULT_TOOL_ALIASES): ParsedRule {
  const m = /^\s*([^()\s]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(text);
  if (!m) throw new RuleValidationError([`"${text}": expected Tool or Tool(specifier)`]);
  const tool = m[1];
  let specifier: string | undefined = m[2]?.trim();
  if (specifier === '' || specifier === '*' || specifier === '**') specifier = undefined;
  let kind: RuleKind = KIND_OF[tool] ?? 'tool';
  if (!KIND_OF[tool]) for (const [k, names] of Object.entries(aliases)) if (KIND_OF[k] && names.includes(tool)) kind = KIND_OF[k];
  return { source: text.trim(), decision, tool, specifier, kind };
}

function normalizeRules(list: RuleInput[] | undefined, decision: RuleDecision, aliases: Record<string, string[]>, errors: string[]): ParsedRule[] {
  const out: ParsedRule[] = [];
  for (const r of list ?? []) {
    const obj = typeof r === 'string' ? { rule: r } : r;
    try {
      const p = parseRule(obj.rule, decision, aliases);
      p.reason = obj.reason;
      p.tests = obj.tests;
      if (p.kind === 'fetch' && p.specifier && !p.specifier.startsWith('domain:')) errors.push(`${decision} "${p.source}": WebFetch specifiers must be domain:<host>`);
      if (p.kind === 'tool' && p.specifier && !/^[\w.-]+:/.test(p.specifier)) errors.push(`${decision} "${p.source}": specifier must be param:value for non-shell/file tools`);
      if (p.kind === 'tool' && p.specifier && decision === 'allow') errors.push(`allow "${p.source}": param:value specifiers are only allowed in deny/ask/forbid (they are bypassable as allow rules)`);
      if (decision === 'allow' && /^mcp__[^_]*\*/.test(p.tool)) errors.push(`allow "${p.source}": MCP allow globs must anchor a literal server name (mcp__server__*)`);
      out.push(p);
    } catch (e) {
      errors.push(...((e as RuleValidationError).details ?? [String(e)]));
    }
  }
  return out;
}

export interface RuleContext {
  cwd: string;
  home: string;
  resolve?: (p: string) => string;
  aliases?: Record<string, string[]>;
  maxCommandLength?: number;
}

interface Facts {
  name: string;
  input: Record<string, unknown>;
  tool?: Tool;
  isShell: boolean;
  isEdit: boolean;
  shell?: ShellAnalysis;
  paths: string[];
}

function factsOf(call: Pick<ToolCallInfo, 'name' | 'input' | 'tool'>, ctx: RuleContext): Facts {
  const aliases = ctx.aliases ?? DEFAULT_TOOL_ALIASES;
  const input = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const isShell = (aliases.Bash ?? ['bash']).includes(call.name);
  const resolve = ctx.resolve ?? ((p: string) => path.resolve(ctx.cwd, expandHome(p, ctx.home)));
  return {
    name: call.name,
    input,
    tool: call.tool,
    isShell,
    isEdit: (aliases.Edit ?? []).includes(call.name),
    shell: isShell && typeof input.command === 'string' ? analyzeShellCached(input.command, { cwd: ctx.cwd, home: ctx.home, maxLength: ctx.maxCommandLength }) : undefined,
    paths: toolPaths(call.name, input).map((p) => {
      try {
        return resolve(expandHome(p, ctx.home));
      } catch {
        return path.resolve(ctx.cwd, expandHome(p, ctx.home)); // confined environments may throw for outside paths
      }
    }),
  };
}

/** Expand the variables a shell path can be resolved with statically: `$HOME`/`${HOME}` and `$PWD`/`${PWD}`. */
function expandShellVars(t: string, ctx: RuleContext): string {
  return t.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, ctx.home).replace(/^\$(?:PWD|\{PWD\})(?=\/|$)/, ctx.cwd);
}

/** Resolve shell targets; unresolvable ones (other `$` expansions or globs) are returned as undefined. */
function resolveShellTargets(targets: string[], ctx: RuleContext): Array<string | undefined> {
  return targets.map((raw) => {
    const t = expandShellVars(raw, ctx);
    return /[$`*?[]/.test(t) || t === '{}' ? undefined : path.resolve(ctx.cwd, expandHome(t, ctx.home));
  });
}

/**
 * Forms a subcommand is matched in for deny/ask rules: the rule text, the full text, and argv
 * normalized the way the program sees it — without leading assignments, argv[0] reduced to its
 * basename (`/bin/rm` → `rm`), and git global options stripped (`git -C x push` → `git push`) —
 * so `GIT_EDITOR=true git rebase -i` still matches `Bash(git rebase *)`.
 */
function denyMatchTexts(s: SimpleCommand): string[] {
  const texts = [s.text, s.fullText];
  if (s.argv.length) {
    texts.push(s.argv.join(' '), [s.program, ...s.argv.slice(1)].join(' '));
    if (s.program === 'git') {
      const g = gitParts(s.argv);
      texts.push(['git', g.sub, ...g.args].join(' '));
    }
  }
  return texts;
}

function commandPattern(spec: string): RegExp {
  let p = spec.trim().replace(/\s+/g, ' ');
  if (p.endsWith(':*')) p = p.slice(0, -2) + ' *';
  let tail = '';
  if (p.endsWith(' *')) {
    p = p.slice(0, -2);
    tail = '(?: .*)?';
  }
  return new RegExp('^' + p.split('*').map(escapeRe).join('.*') + tail + '$', 's');
}

/**
 * Subcommand text is the parsed command (quotes removed), so a rule written with quotes,
 * Bash(git commit -m "wip"), is also matched in that parsed form.
 */
function shellSpecMatches(spec: string, text: string): boolean {
  return commandPattern(spec).test(text) || (/["']/.test(spec) && (parsedCommandPattern(spec)?.test(text) ?? false));
}

/** commandPattern of a quoted specifier in the parsed form subcommand text uses; null if it isn't one simple command. */
function parsedCommandPattern(spec: string): RegExp | null {
  const a = analyzeShellCached(spec);
  const cmds = a.subcommands.filter((s) => s.text !== '');
  return !a.unparseable && cmds.length === 1 ? commandPattern(cmds[0].text) : null;
}

function nameMatches(ruleTool: string, callName: string, aliases: Record<string, string[]>): boolean {
  if (aliases[ruleTool]) return aliases[ruleTool].includes(callName) || callName === ruleTool;
  if (ruleTool.includes('*')) return globRe(ruleTool).test(callName);
  return ruleTool === callName;
}

/**
 * Does `rule` match the call? `every` = allow semantics (all subcommands/paths), `any` = deny/ask
 * semantics. `'maybe'` (any mode only): a shell path target could not be resolved statically
 * (`cat $DIR/id_rsa`), so the rule may match — callers must not treat that as a non-match.
 */
function matchRule(rule: ParsedRule, f: Facts, ctx: RuleContext, mode: 'every' | 'any'): boolean | 'maybe' {
  const aliases = ctx.aliases ?? DEFAULT_TOOL_ALIASES;
  const direct = nameMatches(rule.tool, f.name, aliases);
  const crossShell = mode === 'any' && !!rule.specifier && (rule.kind === 'read' || rule.kind === 'edit') && f.isShell;
  const crossEdit = mode === 'any' && !!rule.specifier && rule.kind === 'read' && f.isEdit;
  if (!direct && !crossShell && !crossEdit) return false;
  if (!rule.specifier) return direct;
  const spec = rule.specifier;
  switch (rule.kind) {
    case 'shell': {
      const a = f.shell;
      if (!a) return false;
      const re = commandPattern(spec);
      const hit = (t: string) => shellSpecMatches(spec, t);
      const cmds = a.subcommands.filter((s) => s.text !== '');
      if (mode === 'every') return !a.unparseable && cmds.length > 0 && cmds.every((s) => hit(s.text));
      return cmds.some((s) => denyMatchTexts(s).some(hit)) || re.test(a.command.trim().replace(/\s+/g, ' '));
    }
    case 'read':
    case 'edit': {
      const pred = compilePathPattern(spec, ctx.cwd, ctx.home);
      let targets: Array<string | undefined>;
      let dynamic = false;
      if (f.isShell && !direct) {
        const a = f.shell;
        if (!a) return false;
        const raw = (rule.kind === 'edit' ? a.writeTargets : [...a.readTargets, ...a.writeTargets]).map((t) => expandShellVars(t, ctx));
        targets = resolveShellTargets(raw, ctx);
        dynamic = raw.some((t) => /[$`]/.test(t));
        // A glob under a denied directory (`cat ~/.ssh/*`) matches `~/.ssh/**` when taken literally.
        if (mode === 'any') for (const t of raw) if (/[*?[]/.test(t) && !/[$`]/.test(t)) targets.push(path.resolve(ctx.cwd, expandHome(t, ctx.home)));
      } else targets = f.paths;
      const known = targets.filter((t): t is string => t !== undefined);
      if (mode === 'every') return known.length > 0 && known.length === targets.length && known.every(pred);
      return known.some(pred) || (dynamic ? 'maybe' : false);
    }
    case 'fetch': {
      const url = typeof f.input.url === 'string' ? f.input.url : undefined;
      if (!url) return false;
      let host: string;
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return false;
      }
      return globRe(spec.slice('domain:'.length).toLowerCase()).test(host);
    }
    case 'tool': {
      const i = spec.indexOf(':');
      const v = f.input[spec.slice(0, i)];
      return v !== undefined && typeof v !== 'object' && globRe(spec.slice(i + 1)).test(String(v));
    }
  }
}

/**
 * Allow coverage for a call: every subcommand (shell) or every path (file tools) must be
 * matched by SOME applicable allow rule; returns the rules used, or undefined.
 */
function allowCoverage(allow: ParsedRule[], f: Facts, ctx: RuleContext): ParsedRule[] | undefined {
  const aliases = ctx.aliases ?? DEFAULT_TOOL_ALIASES;
  const applicable = allow.filter((r) => nameMatches(r.tool, f.name, aliases));
  if (!applicable.length) return undefined;
  const bare = applicable.find((r) => !r.specifier);
  if (bare) return f.shell?.unparseable ? undefined : [bare];
  const used = new Set<ParsedRule>();
  if (f.shell) {
    const cmds = f.shell.subcommands.filter((s) => s.text !== '');
    if (f.shell.unparseable || !cmds.length) return undefined;
    for (const c of cmds) {
      const r = applicable.find((x) => x.kind === 'shell' && shellSpecMatches(x.specifier!, c.text));
      if (!r) return undefined;
      used.add(r);
    }
    return [...used];
  }
  const pathRules = applicable.filter((r) => r.kind === 'read' || r.kind === 'edit');
  if (pathRules.length) {
    if (!f.paths.length) return undefined;
    for (const p of f.paths) {
      const r = pathRules.find((x) => compilePathPattern(x.specifier!, ctx.cwd, ctx.home)(p));
      if (!r) return undefined;
      used.add(r);
    }
    return [...used];
  }
  const r = applicable.find((x) => matchRule(x, f, ctx, 'every') === true);
  return r ? [r] : undefined;
}

function testCallFor(rule: ParsedRule, t: string | RuleTestCall, aliases: Record<string, string[]>): RuleTestCall {
  if (typeof t !== 'string') return t;
  const first = (k: string) => (aliases[rule.tool] ? aliases[rule.tool][0] : undefined) ?? aliases[k]?.[0] ?? rule.tool;
  switch (rule.kind) {
    case 'shell':
      return { tool: aliases[rule.tool] ? aliases[rule.tool][0] : rule.tool, input: { command: t } };
    case 'read':
      return { tool: first('Read'), input: { path: t } };
    case 'edit':
      return { tool: first('Edit'), input: { path: t, content: '' } };
    case 'fetch':
      return { tool: first('WebFetch'), input: { url: t.includes('://') ? t : `https://${t}` } };
    default:
      return { tool: rule.tool.includes('*') || aliases[rule.tool] ? t : rule.tool, input: {} };
  }
}

const asCall = (t: RuleTestCall) => ({ name: t.tool, input: t.input });

export interface RuleLists {
  allow?: RuleInput[];
  ask?: RuleInput[];
  deny?: RuleInput[];
  forbid?: RuleInput[];
}

/**
 * Parse rules and run their embedded tests. Throws RuleValidationError listing every
 * problem (syntax, disallowed forms, failing match/notMatch examples).
 */
export function validateRules(lists: RuleLists, opts: { cwd?: string; home?: string; aliases?: Record<string, string[]> } = {}): Record<RuleDecision, ParsedRule[]> {
  const aliases = opts.aliases ?? DEFAULT_TOOL_ALIASES;
  const errors: string[] = [];
  const parsed = {
    forbid: normalizeRules(lists.forbid, 'forbid', aliases, errors),
    deny: normalizeRules(lists.deny, 'deny', aliases, errors),
    ask: normalizeRules(lists.ask, 'ask', aliases, errors),
    allow: normalizeRules(lists.allow, 'allow', aliases, errors),
  };
  const ctx: RuleContext = { cwd: opts.cwd ?? process.cwd(), home: opts.home ?? process.env.HOME ?? '/root', aliases };
  for (const rule of Object.values(parsed).flat()) {
    const mode = rule.decision === 'allow' ? 'every' : 'any';
    for (const t of rule.tests?.match ?? []) {
      if (matchRule(rule, factsOf(asCall(testCallFor(rule, t, aliases)), ctx), ctx, mode) !== true) errors.push(`${rule.decision} "${rule.source}": expected to match ${JSON.stringify(t)}`);
    }
    for (const t of rule.tests?.notMatch ?? []) {
      if (matchRule(rule, factsOf(asCall(testCallFor(rule, t, aliases)), ctx), ctx, mode) !== false) errors.push(`${rule.decision} "${rule.source}": expected NOT to match ${JSON.stringify(t)}`);
    }
  }
  if (errors.length) throw new RuleValidationError(errors);
  return parsed;
}

/** True for allow rules that grant arbitrary code execution (suspended in autonomous mode). */
export function isBroadExecAllow(rule: ParsedRule): boolean {
  if (rule.kind === 'shell') {
    if (!rule.specifier) return true;
    const lit = rule.specifier.split('*')[0].trim();
    if (!lit) return true;
    const words = lit.split(/\s+/);
    if (/^(python[0-9.]*|node|deno|bun|bunx|ruby|perl|php|bash|sh|zsh|eval|exec|env|xargs|sudo|npx|uvx|pipx|docker|make|just|task)$/.test(words[0])) return true;
    return /^(npm|pnpm|yarn)$/.test(words[0]) && (words.length === 1 || /^(run|exec|dlx|x)$/.test(words[1]));
  }
  return !rule.specifier && (rule.tool === 'Agent' || rule.tool === 'Task');
}

/** Does a single rule string match this call (deny/ask semantics)? Used for Claude-format hook `if` filters. */
export function ruleMatchesCall(ruleText: string, call: Pick<ToolCallInfo, 'name' | 'input' | 'tool'>, ctx: RuleContext): boolean {
  const rule = parseRule(ruleText, 'ask', ctx.aliases);
  const facts = factsOf(call, ctx);
  if (facts.shell?.unparseable) return nameMatches(rule.tool, call.name, ctx.aliases ?? DEFAULT_TOOL_ALIASES); // fail toward running the hook
  return matchRule(rule, facts, ctx, 'any') !== false; // 'maybe' also runs the hook
}

export interface PermissionVerdict {
  decision: 'allow' | 'ask' | 'deny';
  forbidden: boolean;
  /** A specific rule/breaker fired (vs. the default decision). */
  explicit: boolean;
  source: 'critical-path' | 'forbid' | 'deny' | 'plan-mode' | 'ask' | 'unparseable' | 'allow' | 'accept-edits' | 'read-only' | 'harness-tool' | 'default';
  rule?: string;
  reason: string;
}

export interface PermissionEngineOptions extends RuleLists {
  defaultDecision?: 'ask' | 'deny' | 'allow';
  readOnlyAutoAllow?: boolean;
  aliases?: Record<string, string[]>;
  protectedPaths?: string[];
  /** Extra tools usable in plan mode besides read-only ones. Default: todo_write, ask_human, plan_actions. */
  planModeTools?: string[];
  maxCommandLength?: number;
  /** Directory used to evaluate embedded rule tests. Default process.cwd(). */
  testCwd?: string;
  home?: string;
}

export interface PermissionEngine {
  rules: Record<RuleDecision, ParsedRule[]>;
  evaluate(call: Pick<ToolCallInfo, 'name' | 'input' | 'tool'>, ctx: RuleContext, mode?: PermissionMode): PermissionVerdict;
}

export function createPermissionEngine(opts: PermissionEngineOptions = {}): PermissionEngine {
  const aliases = opts.aliases ?? DEFAULT_TOOL_ALIASES;
  const rules = validateRules(opts, { cwd: opts.testCwd, home: opts.home, aliases });
  const planTools = new Set(opts.planModeTools ?? ['todo_write', 'ask_human', 'plan_actions']);
  const why = (r: ParsedRule) => (r.reason ? ` (${r.reason})` : '');

  return {
    rules,
    evaluate(call, rawCtx, mode = 'default') {
      const ctx: RuleContext = { aliases, maxCommandLength: opts.maxCommandLength, ...rawCtx };
      const f = factsOf(call, ctx);
      const first = (list: ParsedRule[], m: 'every' | 'any') => list.find((r) => matchRule(r, f, ctx, m) === true);
      const isProtected = (abs: string) => !AGENT_NOTES_PATH.test(abs) && (opts.protectedPaths ?? DEFAULT_PROTECTED_PATHS).some((p) => compilePathPattern(p, ctx.cwd, ctx.home)(abs));
      const command = f.shell ? `\`${f.shell.command.length > 200 ? f.shell.command.slice(0, 200) + '…' : f.shell.command}\`` : call.name;

      if (f.shell?.criticalPathRemoval) {
        return { decision: 'deny', forbidden: true, explicit: true, source: 'critical-path', reason: `[forbidden] ${command} recursively removes a critical path (/, a top-level directory, $HOME, the workspace or one of its parents, or a path built from a possibly-empty variable). This circuit breaker cannot be overridden. Delete specific paths inside the workspace instead, and guard variables with \${VAR:?}.` };
      }
      let r = first(rules.forbid, 'any');
      if (r) return { decision: 'deny', forbidden: true, explicit: true, source: 'forbid', rule: r.source, reason: `[forbidden] ${command} matches forbid rule ${r.source}${why(r)}. This cannot be approved by any hook, mode or approver; do not retry — accomplish the goal another way or report it as blocked.` };
      r = first(rules.deny, 'any');
      if (r) return { decision: 'deny', forbidden: false, explicit: true, source: 'deny', rule: r.source, reason: `${command} matches deny rule ${r.source}${why(r)}. Choose an approach that does not need this action.` };

      const readOnlyCall = f.shell ? f.shell.readOnly : call.tool?.annotations?.readOnly === true;
      // Harness-internal tools (todo list, ask_human...) only change the agent's own working state: allowed in every mode.
      if (planTools.has(call.name) && !f.shell) {
        r = first(rules.ask, 'any');
        if (!r) return { decision: 'allow', forbidden: false, explicit: false, source: 'harness-tool', reason: `${call.name} only changes the agent's own working state` };
      }
      if (mode === 'plan' && !readOnlyCall && !planTools.has(call.name)) {
        return { decision: 'deny', forbidden: false, explicit: true, source: 'plan-mode', reason: `Plan mode: only read-only actions are allowed, so ${command} was not run. Finish investigating, then present your plan instead of making changes.` };
      }
      // A forbid/deny rule that may match an unresolvable target (`cat $DIR/.env`) needs approval, never a silent pass.
      r = [...rules.forbid, ...rules.deny].find((x) => matchRule(x, f, ctx, 'any') === 'maybe');
      if (r) return { decision: 'ask', forbidden: false, explicit: true, source: 'ask', rule: r.source, reason: `${command} has a path that cannot be resolved statically and may match ${r.decision} rule ${r.source}${why(r)}, so it needs approval. Use literal paths.` };
      r = first(rules.ask, 'any');
      if (r) return { decision: 'ask', forbidden: false, explicit: true, source: 'ask', rule: r.source, reason: `${command} matches ask rule ${r.source}${why(r)} and needs approval.` };
      if (f.shell && (f.shell.unparseable || f.shell.tooLong)) {
        const what = f.shell.tooLong ? `is longer than ${opts.maxCommandLength ?? 10_000} characters` : `could not be parsed (${f.shell.errors.join('; ')})`;
        return { decision: 'ask', forbidden: false, explicit: true, source: 'unparseable', reason: `The command ${what}, so it cannot be checked against the rules and needs approval. Prefer shorter commands without complex quoting.` };
      }

      const shellWritesOk = !f.shell || resolveShellTargets(f.shell.writeTargets, ctx).every((t) => t !== undefined && isInside(t, ctx.cwd) && !isProtected(t));
      const covered = shellWritesOk ? allowCoverage(mode === 'autonomous' ? rules.allow.filter((x) => !isBroadExecAllow(x)) : rules.allow, f, ctx) : undefined;
      if (covered) {
        const names = covered.map((x) => x.source).join(', ');
        return { decision: 'allow', forbidden: false, explicit: true, source: 'allow', rule: names, reason: `allowed by rule ${names}` };
      }
      if (mode === 'acceptEdits') {
        const editOk = f.isEdit && f.paths.length > 0 && f.paths.every((p) => isInside(p, ctx.cwd) && !isProtected(p));
        const fsShellOk = !!f.shell && !f.shell.unparseable && f.shell.writeTargets.length > 0 && shellWritesOk && f.shell.subcommands.every((s) => ['mkdir', 'touch', 'mv', 'cp', 'cd', ''].includes(s.program));
        if (editOk || fsShellOk) return { decision: 'allow', forbidden: false, explicit: false, source: 'accept-edits', reason: 'acceptEdits mode: workspace file change' };
      }
      // An open-world/exfiltration tool is only "read-only" locally. Allow rules written for it
      // (`WebFetch(domain:example.com)`) are a whitelist: calls they don't cover go to the default.
      const whitelisted = (call.tool?.annotations?.openWorld === true || call.tool?.annotations?.exfiltration === true) && rules.allow.some((x) => nameMatches(x.tool, call.name, aliases));
      if ((opts.readOnlyAutoAllow ?? true) && readOnlyCall && !whitelisted) return { decision: 'allow', forbidden: false, explicit: false, source: 'read-only', reason: 'read-only action' };

      const d = opts.defaultDecision ?? 'ask';
      return { decision: d, forbidden: false, explicit: false, source: 'default', reason: d === 'allow' ? 'no rule matched (default allow)' : `${command} is not covered by any allow rule${d === 'ask' ? ' and needs approval' : ' (default deny). Use an allowed tool or command instead'}.` };
    },
  };
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export const PERMISSION_MODE_KEY = 'guardrails.permissionMode';

export function setPermissionMode(session: SessionHandle, mode: PermissionMode): void {
  const prev = session.state.get(PERMISSION_MODE_KEY);
  session.state.set(PERMISSION_MODE_KEY, mode);
  emitCustom(session, 'guardrails.permission-mode', { from: prev ?? null, to: mode });
}

export function getPermissionMode(session: SessionHandle): PermissionMode | undefined {
  return session.state.get(PERMISSION_MODE_KEY) as PermissionMode | undefined;
}

export interface PermissionRulesOptions extends PermissionEngineOptions {
  /** Initial mode (overridden by session.state `guardrails.permissionMode`). Default 'default'. */
  mode?: PermissionMode;
  /** Autonomous mode: resolve asks inline with this resolver (e.g. modelApprover). */
  resolver?: PermissionResolver;
  /** Return decision 'allow' (short-circuits later transform hooks) instead of a non-terminal marker. Default false. */
  explicitAllow?: boolean;
  priority?: number;
}

export function permissionRules(opts: PermissionRulesOptions = {}): HarnessPlugin & { engine: PermissionEngine } {
  const engine = createPermissionEngine(opts);
  return {
    name: 'permission-rules',
    engine,
    hooks: [
      {
        event: 'tool.call',
        name: 'permission-rules',
        tier: 'policy',
        priority: opts.priority ?? 5,
        handler: async ({ payload, session }) => {
          const call = payload.call;
          const mode = getPermissionMode(session) ?? opts.mode ?? 'default';
          const env = session.config.env;
          const home = opts.home ?? process.env.HOME ?? '/root';
          const v = engine.evaluate(call, { cwd: env.cwd, home, resolve: (p) => env.resolve(p) }, mode);
          let decision: 'allow' | 'ask' | 'deny' = v.decision;
          let reason = v.reason;
          const approval = hookApproved(session, call.id);
          if (decision === 'ask' && !v.explicit && approval) {
            decision = 'allow';
            reason = `approved by ${approval.source}${approval.reason ? `: ${approval.reason}` : ''}`;
          } else if (decision === 'ask' && mode === 'dontAsk') {
            decision = 'deny';
            reason = `${v.reason} dontAsk mode denies anything that would need approval; find an allowed way to proceed.`;
          } else if (decision === 'ask' && mode === 'autonomous' && opts.resolver) {
            const r = await opts.resolver(call, v.reason, session);
            decision = r.decision;
            reason = r.reason ?? (r.decision === 'allow' ? 'approved by resolver' : `${v.reason} Not approved.`);
          }
          recordDecision(session, call.id, { source: 'permission-rules', decision, reason, explicit: v.explicit, forbidden: v.forbidden });
          emitCustom(session, 'guardrails.permission', { callId: call.id, tool: call.name, mode, decision, source: v.source, rule: v.rule, forbidden: v.forbidden });
          if (decision === 'allow') {
            const earlierAsk = decisionsFor(session, call.id).some((e) => e.source !== 'permission-rules' && (e.decision === 'ask' || e.decision === 'defer'));
            return { decision: opts.explicitAllow && !earlierAsk ? 'allow' : 'continue', reason };
          }
          return { decision, reason };
        },
      },
    ],
  };
}
