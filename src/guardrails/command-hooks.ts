/**
 * Claude-Code-format command hooks — run hook scripts written for Claude Code inside
 * harness-forge sessions.
 *
 * Evidence (research/07 §1, §2.2, §3.8): Codex, Factory, Copilot and Cursor converged on
 * Claude Code's contract — JSON on stdin, exit code 2 = block, `PreToolUse`
 * `hookSpecificOutput.permissionDecision` (allow|deny|ask|defer) + `updatedInput`.
 * "A toolkit that speaks this contract natively gets ecosystem compatibility almost for free."
 *
 * Input envelope (§2.2): session_id, transcript_path (omitted when unknown), cwd,
 * permission_mode, hook_event_name; tool events add tool_name, tool_input, tool_use_id;
 * PostToolUse adds tool_response (the model-visible result text) and duration_ms; Stop /
 * SubagentStop add stop_hook_active and last_assistant_message; UserPromptSubmit adds
 * prompt; SessionStart adds source (startup|resume — its matcher values); PreCompact adds
 * trigger (auto). Tool names/inputs are translated to Claude names (bash→Bash, path→file_path)
 * and `updatedInput` is translated back.
 *
 * Output mapping:
 *  exit 0 + JSON stdout  continue:false(+stopReason) → stopSession; PreToolUse
 *                        hookSpecificOutput.permissionDecision (legacy decision approve|block)
 *                        + permissionDecisionReason, updatedInput, additionalContext;
 *                        PostToolUse decision:block → result blocked, hookSpecificOutput.
 *                        updatedToolOutput → replaced result; Stop/SubagentStop/UserPromptSubmit/
 *                        PreCompact decision:block + reason; systemMessage → custom event (user-facing).
 *  exit 0 + plain stdout context for UserPromptSubmit and SessionStart.
 *  exit 2                block/deny with stderr as the reason (JSON ignored; cannot be overridden
 *                        by JSON allow). Non-blocking for SessionStart/SessionEnd.
 *  other exit / timeout  non-blocking error unless the stdout JSON is valid; with failMode
 *                        'closed' the hook bus converts the error into deny/block — except
 *                        Stop/SubagentStop, where failing closed would force endless
 *                        continuation, so errors there always allow the stop (§3.7).
 * Composition with guardrails: PreToolUse hooks run at policy tier, priority 2 — BEFORE
 * permissionRules (5) and the other guards — so any `updatedInput` is re-checked by them
 * (Claude Code re-evaluates updatedInput against permission rules). A hook `allow` is recorded
 * in the decision ledger and returned as a non-terminal marker: permissionRules turns its
 * *default* ask into allow, but explicit ask/deny rules and guards still apply (Claude Code:
 * "a hook allow does not override deny/ask rules").
 *
 * Defaults: failMode 'open' (Claude Code semantics; research recommends 'closed' for guard
 * hooks), timeout 600 s (30 s for UserPromptSubmit), Stop/UserPromptSubmit at policy tier
 * (priority 50), PostToolUse at transform tier, SessionStart/SessionEnd/PreCompact as observers.
 * Security: command hooks run with the harness's privileges — only load trusted settings.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { HookEventName, HookOutcome, HookRegistration, HookEvent, SessionHandle, ToolCallInfo } from '../core/types.ts';
import { resultText, textOf } from '../core/util.ts';
import { emitCustom, recordDecision } from './ledger.ts';
import { getPermissionMode, ruleMatchesCall } from './rules.ts';
import { subprocessEnvScrub } from './secrets.ts';

export type ClaudeHookEvent = 'PreToolUse' | 'PostToolUse' | 'Stop' | 'UserPromptSubmit' | 'SessionStart' | 'SessionEnd' | 'PreCompact' | 'SubagentStop';

export const CLAUDE_HOOK_EVENTS: Record<ClaudeHookEvent, HookEventName> = {
  PreToolUse: 'tool.call',
  PostToolUse: 'tool.result',
  Stop: 'stop',
  SubagentStop: 'stop',
  UserPromptSubmit: 'prompt.submit',
  SessionStart: 'session.start',
  SessionEnd: 'session.end',
  PreCompact: 'compact.before',
};

/** harness tool name → Claude Code tool name. */
export const DEFAULT_CLAUDE_TOOL_NAMES: Record<string, string> = {
  bash: 'Bash',
  bash_background: 'Bash',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  multi_edit: 'MultiEdit',
  glob: 'Glob',
  grep: 'Grep',
  ls: 'LS',
  web_fetch: 'WebFetch',
  web_search: 'WebSearch',
  todo_write: 'TodoWrite',
  notebook_edit: 'NotebookEdit',
  task: 'Task',
  agent: 'Task',
};

export interface CommandHookOptions {
  event: ClaudeHookEvent;
  /** Claude matcher: omitted/''/'*' = all; letters/digits/_/-/,/| = exact names; otherwise an unanchored regex. Matches Claude and harness tool names. */
  matcher?: string;
  command: string;
  /** Exec form (no shell). */
  args?: string[];
  timeoutMs?: number;
  failMode?: 'open' | 'closed';
  /** Permission-rule filter for tool events, e.g. "Bash(rm *)". */
  if?: string;
  name?: string;
  tier?: HookRegistration['tier'];
  priority?: number;
  env?: Record<string, string>;
  /** Remove secret-looking variables from the hook's environment. Default false. */
  scrubEnv?: boolean;
  /** Working directory for the process (default: the environment cwd if it exists on this host). */
  cwd?: string;
  toolNames?: Record<string, string>;
  transcriptPath?: string | ((session: SessionHandle) => string | undefined);
  maxOutputBytes?: number;
}

interface RunOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runProcess(opts: CommandHookOptions, stdin: string, cwd: string, env: Record<string, string>, timeoutMs: number): Promise<RunOutput> {
  return new Promise((resolve, reject) => {
    const max = opts.maxOutputBytes ?? 1_000_000;
    const common = { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' };
    const child = opts.args ? spawn(opts.command, opts.args, common) : spawn(opts.command, { ...common, shell: existsSync('/bin/bash') ? '/bin/bash' : true });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r: RunOutput | Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      r instanceof Error ? reject(r) : resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        if (child.pid && common.detached) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      finish({ exitCode: null, stdout, stderr, timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < max) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < max) stderr += d.toString('utf8');
    });
    child.on('error', (e) => finish(e));
    child.on('close', (code) => finish({ exitCode: code, stdout, stderr, timedOut: false }));
    child.stdin.on('error', () => {
      /* hook did not read stdin */
    });
    child.stdin.end(stdin);
  });
}

function claudeMatcher(matcher: string | undefined, names: Array<string | undefined>): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  const candidates = names.filter((n): n is string => !!n);
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) {
    const wanted = matcher.split(/[|,]/).map((x) => x.trim()).filter(Boolean);
    return candidates.some((n) => wanted.includes(n));
  }
  try {
    const re = new RegExp(matcher);
    return candidates.some((n) => re.test(n));
  } catch {
    return false;
  }
}

/** Harness tool input → Claude Code field names (adds file_path/timeout aliases; keeps originals). */
export function toClaudeToolInput(name: string, input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const i = { ...(input as Record<string, unknown>) };
  if (typeof i.path === 'string' && i.file_path === undefined && ['read', 'write', 'edit', 'multi_edit', 'notebook_edit'].includes(name)) i.file_path = i.path;
  if (typeof i.timeout_ms === 'number' && i.timeout === undefined) i.timeout = i.timeout_ms;
  return i;
}

/** Claude Code field names in `updatedInput` → harness tool input. */
export function fromClaudeToolInput(name: string, original: unknown, updated: unknown): unknown {
  if (!updated || typeof updated !== 'object' || Array.isArray(updated)) return updated;
  const u = { ...(updated as Record<string, unknown>) };
  const orig = (original && typeof original === 'object' ? original : {}) as Record<string, unknown>;
  if (u.file_path !== undefined && !('file_path' in orig)) {
    if (u.path === undefined || u.path === orig.path) u.path = u.file_path;
    delete u.file_path;
  }
  if (u.timeout !== undefined && !('timeout' in orig)) {
    if ('timeout_ms' in orig || name === 'bash') u.timeout_ms = u.timeout;
    delete u.timeout;
  }
  return u;
}

function parseJsonObject(stdout: string): Record<string, any> | undefined {
  const t = stdout.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return undefined;
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function defaultTier(event: ClaudeHookEvent): NonNullable<HookRegistration['tier']> {
  if (event === 'PostToolUse') return 'transform';
  if (event === 'SessionStart' || event === 'SessionEnd' || event === 'PreCompact') return 'observer';
  return 'policy';
}

export function commandHook(opts: CommandHookOptions): HookRegistration<any> {
  const event = opts.event;
  const busEvent = CLAUDE_HOOK_EVENTS[event];
  if (!busEvent) throw new Error(`unsupported Claude hook event: ${event}`);
  const tier = opts.tier ?? defaultTier(event);
  const failMode = opts.failMode ?? 'open';
  const timeoutMs = opts.timeoutMs ?? (event === 'UserPromptSubmit' ? 30_000 : 600_000);
  const toolNames = { ...DEFAULT_CLAUDE_TOOL_NAMES, ...opts.toolNames };
  const isStop = event === 'Stop' || event === 'SubagentStop';
  const name = opts.name ?? `claude-hook:${event}:${opts.command.slice(0, 40)}`;

  const handler = async (ev: HookEvent<any>): Promise<HookOutcome | void> => {
    const { session } = ev;
    if (event === 'Stop' && session.depth > 0) return;
    if (event === 'SubagentStop' && session.depth === 0) return;
    const env = session.config.env;
    const transcript = typeof opts.transcriptPath === 'function' ? opts.transcriptPath(session) : opts.transcriptPath;
    const input: Record<string, unknown> = {
      session_id: session.id,
      ...(transcript ? { transcript_path: transcript } : {}),
      cwd: env.cwd,
      permission_mode: getPermissionMode(session) ?? 'default',
      hook_event_name: event,
    };
    let call: ToolCallInfo | undefined;
    switch (event) {
      case 'PreToolUse':
      case 'PostToolUse': {
        call = ev.payload.call as ToolCallInfo;
        const claudeName = toolNames[call.name] ?? call.name;
        if (!claudeMatcher(opts.matcher, [claudeName, call.name])) return;
        if (opts.if) {
          try {
            if (!ruleMatchesCall(opts.if, call, { cwd: env.cwd, home: process.env.HOME ?? '/root', aliases: undefined })) return;
          } catch {
            /* unparseable filter: fail toward running the hook */
          }
        }
        Object.assign(input, { tool_name: claudeName, tool_input: toClaudeToolInput(call.name, call.input), tool_use_id: call.id });
        if (event === 'PostToolUse') Object.assign(input, { tool_response: resultText(ev.payload.result), duration_ms: ev.payload.durationMs });
        break;
      }
      case 'Stop':
      case 'SubagentStop':
        Object.assign(input, { stop_hook_active: (ev.payload.stopAttempts ?? 1) > 1, last_assistant_message: ev.payload.finalText ?? '' });
        break;
      case 'UserPromptSubmit':
        Object.assign(input, { prompt: textOf(ev.payload.message?.content) });
        break;
      case 'SessionStart': {
        const source = (ev.payload.input as Array<{ role: string }> | undefined)?.some((m) => m.role === 'assistant') ? 'resume' : 'startup';
        if (!claudeMatcher(opts.matcher, [source])) return;
        input.source = source;
        break;
      }
      case 'PreCompact':
        if (!claudeMatcher(opts.matcher, ['auto'])) return;
        input.trigger = 'auto';
        break;
    }

    const cwd = opts.cwd ?? (existsSync(env.cwd) ? env.cwd : process.cwd());
    const baseEnv = opts.scrubEnv ? subprocessEnvScrub(process.env) : (Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>);
    const childEnv = { ...baseEnv, CLAUDE_PROJECT_DIR: env.cwd, HARNESS_SESSION_ID: session.id, ...opts.env };

    let out: RunOutput;
    try {
      out = await runProcess(opts, JSON.stringify(input), cwd, childEnv, timeoutMs);
    } catch (e) {
      return fail(session, `failed to start: ${(e as Error).message}`);
    }
    if (out.timedOut) return fail(session, `timed out after ${timeoutMs}ms`);
    const stderr = out.stderr.trim();

    if (out.exitCode === 2) {
      const reason = stderr || `blocked by hook ${name}`;
      switch (event) {
        case 'PreToolUse':
          return { decision: 'deny', reason };
        case 'SessionStart':
        case 'SessionEnd':
          emitCustom(session, 'guardrails.command-hook.stderr', { hook: name, event, stderr });
          return;
        default:
          return { decision: 'block', reason };
      }
    }
    const json = parseJsonObject(out.stdout);
    if (out.exitCode !== 0 && !json) return fail(session, `exited with code ${out.exitCode}${stderr ? `: ${stderr.slice(0, 500)}` : ''}`);

    const outcome: HookOutcome = {};
    const plain = json ? '' : out.stdout.trim();
    if (json) {
      if (json.continue === false) outcome.stopSession = { reason: typeof json.stopReason === 'string' ? json.stopReason : `stopped by hook ${name}`, status: 'stopped' };
      if (typeof json.systemMessage === 'string') emitCustom(session, 'guardrails.command-hook.system-message', { hook: name, event, message: json.systemMessage });
      const hso = (json.hookSpecificOutput && typeof json.hookSpecificOutput === 'object' ? json.hookSpecificOutput : {}) as Record<string, any>;
      if (typeof hso.additionalContext === 'string' && hso.additionalContext) outcome.addContext = hso.additionalContext;
      const reason = typeof json.reason === 'string' ? json.reason : undefined;
      switch (event) {
        case 'PreToolUse': {
          const legacy = json.decision === 'approve' ? 'allow' : json.decision === 'block' ? 'deny' : undefined;
          const pd = typeof hso.permissionDecision === 'string' ? hso.permissionDecision : legacy;
          const why = typeof hso.permissionDecisionReason === 'string' ? hso.permissionDecisionReason : reason;
          if (pd === 'deny' || pd === 'ask' || pd === 'defer') {
            outcome.decision = pd;
            outcome.reason = why ?? `${pd} by hook ${name}`;
            recordDecision(session, call!.id, { source: `command-hook:${name}`, decision: pd, reason: outcome.reason, explicit: true });
          } else if (pd === 'allow') {
            // Non-terminal: later guards still run; permissionRules converts its default ask into allow.
            outcome.decision = 'continue';
            outcome.reason = why ?? `allowed by hook ${name}`;
            recordDecision(session, call!.id, { source: `command-hook:${name}`, decision: 'allow', reason: outcome.reason, explicit: true });
          }
          const updated = hso.updatedInput ?? json.updatedInput;
          if (updated && typeof updated === 'object' && outcome.decision !== 'deny') outcome.updatedInput = fromClaudeToolInput(call!.name, call!.input, updated);
          break;
        }
        case 'PostToolUse': {
          if (json.decision === 'block') {
            outcome.decision = 'block';
            outcome.reason = reason ?? `blocked by hook ${name}`;
          }
          if (hso.updatedToolOutput !== undefined) {
            const result = ev.payload.result;
            outcome.updatedResult = { ...result, content: typeof hso.updatedToolOutput === 'string' ? hso.updatedToolOutput : JSON.stringify(hso.updatedToolOutput) };
          }
          break;
        }
        case 'Stop':
        case 'SubagentStop':
        case 'UserPromptSubmit':
        case 'PreCompact':
          if (json.decision === 'block') {
            outcome.decision = 'block';
            outcome.reason = reason ?? (isStop ? 'A stop hook requires you to continue working.' : `blocked by hook ${name}`);
          }
          break;
      }
    } else if (plain && (event === 'UserPromptSubmit' || event === 'SessionStart')) {
      outcome.addContext = plain;
    }
    if (out.exitCode !== 0) emitCustom(session, 'guardrails.command-hook.error', { hook: name, event, exitCode: out.exitCode, stderr: stderr.slice(0, 500), honoredJson: true });
    return Object.keys(outcome).length ? outcome : undefined;
  };

  function fail(session: SessionHandle, message: string): void {
    emitCustom(session, 'guardrails.command-hook.error', { hook: name, event, message, failMode });
    // Stop-type events never fail closed (that would force endless continuation); others defer to the bus's failMode.
    if (isStop || failMode === 'open') return;
    throw new Error(`command hook ${name} ${message}`);
  }

  const priority = opts.priority ?? (event === 'PreToolUse' ? 2 : tier === 'policy' ? 50 : tier === 'observer' ? 900 : 400);
  return { event: busEvent, name, tier, priority, failMode, handler };
}

export interface LoadClaudeHooksOptions {
  /** Called for every hook that cannot be converted (unsupported event or handler type). */
  onSkip?: (message: string) => void;
  /** Applied to every generated hook (e.g. { failMode: 'closed', scrubEnv: true }). */
  defaults?: Partial<Omit<CommandHookOptions, 'event' | 'command'>>;
}

/**
 * Convert the "hooks" block of a `.claude/settings.json` (object or JSON text) into HookRegistrations.
 * Absent, blank or non-object settings carry no hooks; malformed JSON text still throws.
 */
export function loadClaudeSettingsHooks(settings: string | Record<string, unknown> | null | undefined, opts: LoadClaudeHooksOptions = {}): HookRegistration<any>[] {
  const obj = (typeof settings === 'string' ? (settings.trim() ? JSON.parse(settings) : null) : settings) as Record<string, any> | null | undefined;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  if (obj.disableAllHooks === true) return [];
  const block = (obj.hooks && typeof obj.hooks === 'object' ? obj.hooks : obj) as Record<string, unknown>;
  const regs: HookRegistration<any>[] = [];
  for (const [event, groups] of Object.entries(block)) {
    if (event === 'disableAllHooks') continue;
    if (!(event in CLAUDE_HOOK_EVENTS)) {
      opts.onSkip?.(`unsupported hook event ${event}`);
      continue;
    }
    if (!Array.isArray(groups)) {
      opts.onSkip?.(`hooks.${event} must be an array of matcher groups`);
      continue;
    }
    groups.forEach((group: Record<string, any>, gi: number) => {
      const handlers = Array.isArray(group?.hooks) ? group.hooks : [];
      handlers.forEach((h: Record<string, any>, hi: number) => {
        if (h?.type !== 'command' || typeof h.command !== 'string') {
          opts.onSkip?.(`hooks.${event}[${gi}].hooks[${hi}]: handler type "${h?.type}" is not supported (command only)`);
          return;
        }
        regs.push(
          commandHook({
            ...opts.defaults,
            event: event as ClaudeHookEvent,
            matcher: typeof group.matcher === 'string' ? group.matcher : undefined,
            command: h.command,
            ...(Array.isArray(h.args) ? { args: h.args.map(String) } : {}),
            ...(typeof h.timeout === 'number' ? { timeoutMs: h.timeout * 1000 } : {}),
            ...(typeof h.if === 'string' ? { if: h.if } : {}),
            ...(h.async === true ? { tier: 'observer' as const } : {}),
            name: `claude-settings:${event}[${gi}][${hi}]`,
          }),
        );
      });
    });
  }
  return regs;
}
