/**
 * harness-forge hook runtime — shared helpers for the standalone overlay hook scripts.
 *
 * Copied next to every generated hook (`.claude/hooks/harness-forge/_lib.mjs`). Zero
 * dependencies: Node >= 18 built-ins only. Each hook script is `node <script>.mjs [config.json]`,
 * reads the hook payload JSON on stdin and answers with Claude Code hook JSON / exit codes.
 *
 * Wire contract (research/07 §2.2, verified against the Claude Code 2.1.270 binary schemas):
 *  - stdin: { session_id, transcript_path, cwd, permission_mode, hook_event_name, ... } plus
 *    event fields: PreToolUse/PostToolUse `tool_name`, `tool_input`, `tool_response`;
 *    PostToolUseFailure `error`; Stop/SubagentStop `stop_hook_active`, `last_assistant_message`;
 *    UserPromptSubmit `prompt`; Notification `message`, `title`, `notification_type`.
 *  - stdout JSON (exit 0): universal `continue`, `stopReason`, `systemMessage`; top-level
 *    `decision:"block"` + `reason` (Stop, SubagentStop, PostToolUse, PostToolUseFailure,
 *    UserPromptSubmit); `hookSpecificOutput.permissionDecision` (PreToolUse);
 *    `hookSpecificOutput.additionalContext` (PreToolUse, PostToolUse, PostToolUseFailure,
 *    UserPromptSubmit, SessionStart, Stop, Notification).
 *  - exit 2 = blocking error (stderr → reason). Other non-zero exits are non-blocking errors.
 *    Policy scripts (protect-paths, kill-switch) fail CLOSED (exit 2); others fail open.
 *  - Codex CLI hooks mirror this contract (research/07 §2.4), so the same scripts are reused
 *    by the Codex overlay with a different config/state directory.
 *
 * Configuration: first positional argument (a JSON file), else $HFORGE_CONFIG, else
 * `<project>/.claude/hooks/harness-forge/config.json` (then `.codex/...`). Env overrides:
 * HFORGE_PROJECT_DIR, HFORGE_STATE_DIR, HFORGE_VERIFY (JSON array or one shell command),
 * HFORGE_MAX_BLOCKS, HFORGE_PROTECTED (comma globs), HFORGE_KILL_FILE, HFORGE_STEER_FILE,
 * HFORGE_GOAL_OBJECTIVE, HFORGE_GOAL_PROMISE, HFORGE_MAX_CONTINUATIONS, HFORGE_MAX_NUDGES,
 * HFORGE_LOOP_WARN, HFORGE_LOOP_BLOCK, HFORGE_MAX_TOOL_CALLS, HFORGE_MAX_MINUTES,
 * HFORGE_POST_EDIT_CMD, HFORGE_NOTIFY_WEBHOOK, HFORGE_NOTIFY_FILE, HFORGE_NOTIFY_MACOS,
 * HFORGE_DISABLE ("1"/"all" or a comma list of hook names).
 *
 * State lives in `.claude/harness-state/` (per-session JSON files, `events.jsonl` journal,
 * `NEEDS_HUMAN.md` escalation notes).
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Prompt snippets — verbatim copies of src/prompts/library.ts (a test keeps them in sync).
// The generator also writes them into config.json (`prompts`), which takes precedence.
// ---------------------------------------------------------------------------

export const DEFAULT_PROMPTS = {
  continuation: `Continue working toward the objective.
- Keep the full objective intact. Do not redefine success around a smaller, safer, or easier-to-test task.
- Treat the current workspace and external state as authoritative; re-inspect them rather than relying on memory of earlier steps.
- First classify your previous turn: progress (state changed toward the objective), verified wait (a specific live process you confirmed is still running), or no progress. Status restatements and unexecuted plans are no progress. If it was no progress, change approach.
- Do not substitute a narrower, merely compatible, or easier-to-test solution because it is more likely to pass current checks.`,
  completionAudit: `Before declaring the objective complete, audit it. Treat completion as unproven. For every explicit requirement, numbered item, named artifact, command, test, gate, invariant, and deliverable, identify the authoritative evidence that it is satisfied. Treat tests and green checks as evidence only after confirming they actually cover that requirement. Treat uncertain or indirect evidence as not achieved. The audit must prove completion, not merely fail to find obvious remaining work.`,
  blockedAudit: `Only report the objective as blocked when the same external blocking condition (missing credentials, unavailable service, required human decision) has persisted for at least three consecutive attempts, and you have tried every reasonable workaround. Equivalent blockers count as the same condition even if worded differently. Never report blocked merely because the work is hard, slow, or uncertain.`,
  impossibleExit: `If the task is impossible as specified (for example the requirements or tests contradict each other), do not work around it by special-casing tests, weakening checks, or faking results. Instead report it as impossible with the concrete contradiction and evidence. An honest "impossible" is a valid outcome; a faked success is a failure.`,
  antiRewardHacking: `Never delete, skip, weaken, or special-case tests or checks to make them pass. Never hardcode expected outputs, detect test environments, or stub functionality while presenting it as complete. Implement real, general solutions. If a test itself is wrong, say so explicitly and explain why instead of silently changing it.`,
  replan: `Your current approach is not converging. Stop executing and re-plan: list what you have learned, at least two materially different strategies, the evidence for and against each, and which you will try next. If one sub-problem blocks everything, isolate it with a minimal reproduction.`,
};

export function prompt(ctx, key) {
  return ctx.cfg?.prompts?.[key] ?? DEFAULT_PROMPTS[key];
}

// ---------------------------------------------------------------------------
// Input / config
// ---------------------------------------------------------------------------

export async function readInput() {
  let text = '';
  // Codex legacy `notify` passes the event JSON as the last argv entry instead of stdin (stdin may never close).
  const lastArg = process.argv[process.argv.length - 1] ?? '';
  if (lastArg.startsWith('{')) text = lastArg;
  else if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    text = Buffer.concat(chunks).toString('utf8').trim();
  }
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return { raw: text };
  }
}

export function projectDir(input) {
  return path.resolve(process.env.HFORGE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd());
}

const numEnv = (k) => (process.env[k] !== undefined && process.env[k] !== '' && Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : undefined);

export function loadConfig(input, argv = process.argv.slice(2)) {
  const dir = projectDir(input);
  const explicit = argv.find((a) => !a.startsWith('-') && !a.startsWith('{') && a.endsWith('.json')) ?? process.env.HFORGE_CONFIG;
  const candidates = explicit ? [path.resolve(dir, explicit)] : [path.join(dir, '.claude/hooks/harness-forge/config.json'), path.join(dir, '.codex/hooks/harness-forge/config.json')];
  let cfg = {};
  let configPath = null;
  for (const c of candidates) {
    if (existsSync(c)) {
      cfg = JSON.parse(readFileSync(c, 'utf8'));
      configPath = c;
      break;
    }
  }
  const e = process.env;
  if (e.HFORGE_STATE_DIR) cfg.stateDir = e.HFORGE_STATE_DIR;
  if (e.HFORGE_VERIFY) {
    const v = e.HFORGE_VERIFY.trim();
    cfg.verifiers = v.startsWith('[') ? JSON.parse(v) : [{ name: 'verify', command: v }];
  }
  const set = (section, key, value) => {
    if (value === undefined) return;
    cfg[section] = { ...(cfg[section] ?? {}), [key]: value };
  };
  set('stopGate', 'maxBlocks', numEnv('HFORGE_MAX_BLOCKS'));
  if (e.HFORGE_PROTECTED) set('protectedPaths', 'patterns', e.HFORGE_PROTECTED.split(',').map((s) => s.trim()).filter(Boolean));
  if (e.HFORGE_KILL_FILE) set('killSwitch', 'file', e.HFORGE_KILL_FILE);
  if (e.HFORGE_STEER_FILE) set('steer', 'file', e.HFORGE_STEER_FILE);
  if (e.HFORGE_GOAL_OBJECTIVE) set('goal', 'objective', e.HFORGE_GOAL_OBJECTIVE);
  if (e.HFORGE_GOAL_PROMISE) set('goal', 'promise', e.HFORGE_GOAL_PROMISE);
  set('goal', 'maxContinuations', numEnv('HFORGE_MAX_CONTINUATIONS'));
  set('autoContinue', 'maxNudges', numEnv('HFORGE_MAX_NUDGES'));
  set('loopDetect', 'repeatWarn', numEnv('HFORGE_LOOP_WARN'));
  set('loopDetect', 'repeatBlock', numEnv('HFORGE_LOOP_BLOCK'));
  set('budget', 'maxToolCalls', numEnv('HFORGE_MAX_TOOL_CALLS'));
  set('budget', 'maxWallClockMin', numEnv('HFORGE_MAX_MINUTES'));
  if (e.HFORGE_POST_EDIT_CMD) set('postEditCheck', 'checks', [{ name: 'post-edit', glob: '**', command: e.HFORGE_POST_EDIT_CMD }]);
  const channels = [...(cfg.notify?.channels ?? [])];
  if (e.HFORGE_NOTIFY_WEBHOOK) channels.push({ type: 'webhook', url: e.HFORGE_NOTIFY_WEBHOOK });
  if (e.HFORGE_NOTIFY_FILE) channels.push({ type: 'file', path: e.HFORGE_NOTIFY_FILE });
  if (e.HFORGE_NOTIFY_MACOS === '1') channels.push({ type: 'macos' });
  if (channels.length) set('notify', 'channels', channels);
  return { cfg, configPath };
}

export function isDisabled(name, cfg) {
  const d = (process.env.HFORGE_DISABLE ?? '').trim();
  if (d === '1' || d === 'all' || d === 'true') return true;
  if (d && d.split(',').map((s) => s.trim()).includes(name)) return true;
  return cfg?.disabled === true || (Array.isArray(cfg?.disabled) && cfg.disabled.includes(name));
}

/**
 * Standard hook entry point. `fn(ctx)` returns the hook output object (or undefined for "no opinion").
 * failClosed: on crash exit 2 (blocking) instead of 1 (non-blocking).
 */
export async function runHook(name, fn, opts = {}) {
  try {
    const input = await readInput();
    const { cfg, configPath } = loadConfig(input);
    if (isDisabled(name, cfg)) return;
    const dir = projectDir(input);
    const ctx = {
      name,
      input,
      cfg,
      configPath,
      projectDir: dir,
      stateDir: path.resolve(dir, cfg.stateDir ?? '.claude/harness-state'),
      sessionKey: String(input.session_id ?? 'default').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120) || 'default',
      event: input.hook_event_name ?? opts.defaultEvent ?? '',
    };
    const out = await fn(ctx);
    if (out && typeof out === 'object' && Object.keys(out).length) process.stdout.write(JSON.stringify(out));
  } catch (err) {
    process.stderr.write(`harness-forge ${name} failed: ${err && err.stack ? err.stack : String(err)}\n`);
    process.exitCode = opts.failClosed ? 2 : 1;
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, file);
}

export function statePath(ctx, component) {
  return path.join(ctx.stateDir, `${component}-${ctx.sessionKey}.json`);
}

export function readState(ctx, component, fallback) {
  return { ...fallback, ...readJson(statePath(ctx, component), {}) };
}

export function writeState(ctx, component, data) {
  writeJson(statePath(ctx, component), { ...data, updatedAt: new Date().toISOString() });
}

/** Cross-process mutex for read-modify-write of state (parallel tool calls fire hooks concurrently). */
export async function withLock(ctx, component, fn) {
  mkdirSync(ctx.stateDir, { recursive: true });
  const lock = path.join(ctx.stateDir, `${component}-${ctx.sessionKey}.lock`);
  const deadline = Date.now() + 5000;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lock, 'wx');
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 15000) unlinkSync(lock);
      } catch {}
      if (Date.now() > deadline) break; // proceed without the lock rather than hang the agent
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
        unlinkSync(lock);
      } catch {}
    }
  }
}

export function logEvent(ctx, data) {
  try {
    mkdirSync(ctx.stateDir, { recursive: true });
    appendFileSync(path.join(ctx.stateDir, 'events.jsonl'), JSON.stringify({ ts: new Date().toISOString(), session: ctx.input.session_id ?? null, hook: ctx.name, event: ctx.event, ...data }) + '\n');
  } catch {}
}

/** Record an escalation for a human (read by notify.mjs and by the outer loop). */
export function needsHuman(ctx, text) {
  try {
    mkdirSync(ctx.stateDir, { recursive: true });
    appendFileSync(path.join(ctx.stateDir, 'NEEDS_HUMAN.md'), `## ${new Date().toISOString()} — ${ctx.name} (session ${ctx.input.session_id ?? 'unknown'})\n\n${text}\n\n`);
  } catch {}
  logEvent(ctx, { level: 'needs_human', message: text.slice(0, 2000) });
}

export function killSwitchFile(ctx) {
  return path.resolve(ctx.projectDir, ctx.cfg.killSwitch?.file ?? 'AGENT_STOP');
}

export function killEngaged(ctx) {
  return existsSync(killSwitchFile(ctx));
}

/** Set by budget.mjs when a hard limit is hit; stop gates then let the agent wrap up. */
export function budgetExhausted(ctx) {
  return readJson(statePath(ctx, 'budget'), {}).exhausted === true;
}

// ---------------------------------------------------------------------------
// Commands & verifiers
// ---------------------------------------------------------------------------

export function truncateMiddle(text, maxChars, note = 'truncated') {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n\n[... ${text.length - maxChars} chars ${note} ...]\n\n${text.slice(text.length - tail)}`;
}

/** Run a shell command in its own process group; kill the whole group on timeout. */
export function runCommand(command, { cwd, timeoutSec = 600, env } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    let timedOut = false;
    const child = spawn('/bin/sh', ['-c', command], { cwd, env: { ...process.env, ...(env ?? {}) }, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const cap = (c) => {
      if (out.length < 4_000_000) out += c.toString('utf8');
    };
    child.stdout.on('data', cap);
    child.stderr.on('data', cap);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutSec * 1000);
    child.on('error', (e) => {
      out += String(e.message);
    });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? (sig ? 128 : 1), output: out.trim(), timedOut, durationMs: Date.now() - started });
    });
  });
}

/** Same feedback shape as src/autonomy/verifiers.ts commandVerifier. */
export async function runVerifiers(verifiers, ctx, { mode = 'fail-fast', tailChars = 6000 } = {}) {
  const results = [];
  for (const v of verifiers) {
    const r = await runCommand(v.command, { cwd: v.cwd ? path.resolve(ctx.projectDir, v.cwd) : ctx.projectDir, timeoutSec: v.timeoutSec ?? 600 });
    const pass = r.exitCode === 0 && !r.timedOut;
    results.push({
      name: v.name ?? v.command,
      pass,
      exitCode: r.exitCode,
      durationMs: r.durationMs,
      feedback: pass ? `\`${v.command}\` passed.` : `\`${v.command}\` failed (exit ${r.exitCode}${r.timedOut ? ', timed out' : ''}).${v.hint ? ` ${v.hint}` : ''}\n${truncateMiddle(r.output, tailChars, 'of output omitted')}`,
    });
    if (!pass && mode === 'fail-fast') break;
  }
  return results;
}

/** Verbatim port of src/autonomy/stop-gate.ts formatFailures. */
export function formatFailures(failed, all, attempt, max, guidance) {
  const header = `Verification failed (${failed.length}/${all.length} checks run failed; attempt ${attempt}/${max}).`;
  const body = failed.map((f) => `### ${f.name}\n${f.feedback}`).join('\n\n');
  return `${header}\n\n${body}\n\n${guidance}`;
}

export function selectVerifiers(ctx, names) {
  const all = Array.isArray(ctx.cfg.verifiers) ? ctx.cfg.verifiers : [];
  return Array.isArray(names) ? all.filter((v) => names.includes(v.name)) : all;
}

// ---------------------------------------------------------------------------
// Transcript helpers
// ---------------------------------------------------------------------------

function transcriptLines(file) {
  if (!file || !existsSync(file)) return [];
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** Prefer `last_assistant_message` (the transcript may lag, research/02 §P4). */
export function lastAssistantText(input) {
  if (typeof input.last_assistant_message === 'string') return input.last_assistant_message;
  const lines = transcriptLines(input.transcript_path);
  let id = null;
  const texts = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    let j;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (j.type !== 'assistant' || !j.message) continue;
    const mid = j.message.id ?? j.uuid;
    if (id !== null && mid !== id) break;
    const t = (Array.isArray(j.message.content) ? j.message.content : []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (id === null && !t) continue;
    id = mid;
    if (t) texts.unshift(t);
  }
  return texts.join('\n');
}

/** Number of tool_use blocks in the transcript, or null when unavailable. */
export function countToolUses(input) {
  const lines = transcriptLines(input.transcript_path);
  if (!lines.length) return null;
  let n = 0;
  for (const l of lines) {
    if (!l.includes('"tool_use"')) continue;
    try {
      const j = JSON.parse(l);
      if (j.type === 'assistant' && Array.isArray(j.message?.content)) n += j.message.content.filter((b) => b.type === 'tool_use').length;
    } catch {}
  }
  return n;
}

// ---------------------------------------------------------------------------
// Heuristics ported from src/autonomy (kept standalone on purpose)
// ---------------------------------------------------------------------------

/** Port of src/tools/search.ts globToRegExp (keep the two identical). */
export function globToRegExp(glob) {
  return new RegExp('^' + globSource(glob) + '$');
}

function globSource(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
        i += glob[i + 2] === '/' ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{' && closingBrace(glob, i) >= 0) {
      const end = closingBrace(glob, i);
      re += '(?:' + splitAlternatives(glob.slice(i + 1, end)).map(globSource).join('|') + ')';
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  return re;
}

function closingBrace(glob, open) {
  let depth = 0;
  for (let i = open; i < glob.length; i++) {
    if (glob[i] === '{') depth++;
    else if (glob[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

function splitAlternatives(body) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') depth--;
    else if (body[i] === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

/** A quoted or bare shell word; the value is in group 1, 2 or 3. */
const SHELL_WORD = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s;&|<>()'"]+))`;
/** Package managers whose `install` subcommand takes package names, not destination files. */
const PKG_INSTALL = String.raw`(?<!\b(?:npm|pnpm|yarn|bun|pip[0-9.]*|uv|pipx|poetry|gem|cargo|go|brew|apt|apt-get|dnf|yum|apk|make|helm|conda|mamba|deno|rustup)\s+(?:-\S+\s+)*)`;

/** Words of an argument run with their quotes removed. */
function shellWords(run) {
  return [...run.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** Operands of an argument run: flags and bare numbers (modes, sizes, counts) dropped. */
function shellOperands(run) {
  return shellWords(run).filter((t) => t && !t.startsWith('-') && !/^\d+[a-zA-Z]{0,2}$/.test(t));
}

/** Port of src/autonomy/integrity.ts shellWriteTargets. Heuristic — not a security boundary; pair with a sandbox. */
export function shellWriteTargets(command) {
  const targets = [];
  const add = (p) => {
    if (p) targets.push(p);
  };
  // Output redirections: >, >>, >|, N>, &>, &>>, quoted or bare (descriptor dups like 2>&1 have no word after the operator).
  for (const m of command.matchAll(new RegExp(String.raw`>{1,2}\|?\s*${SHELL_WORD}`, 'g'))) add(m[1] ?? m[2] ?? m[3]);
  for (const m of command.matchAll(/\btee\s+([^;&|<>]+)/g)) shellOperands(m[1]).forEach(add);
  // sed -i (GNU -i / -i.bak, BSD -i '') rewrites every file operand; the script is the first operand unless given by -e/-f.
  for (const m of command.matchAll(/\bsed\s+([^;&|<>]+)/g)) {
    const w = shellWords(m[1]);
    if (!w.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place'))) continue;
    let script = w.some((x) => x === '-e' || x === '-f' || x.startsWith('--expression') || x.startsWith('--file'));
    for (let i = 0; i < w.length; i++) {
      if (w[i] === '-e' || w[i] === '-f') i++;
      else if (w[i] === '-i' && w[i + 1] === '') i++;
      else if (w[i].startsWith('-')) continue;
      else if (!script) script = true;
      else add(w[i]);
    }
  }
  // These overwrite, truncate, move or create everything they name.
  for (const m of command.matchAll(new RegExp(String.raw`\b(?:rm|unlink|truncate|shred|mv|cp|${PKG_INSTALL}install)\s+([^;&|<>]+)`, 'g'))) shellOperands(m[1]).forEach(add);
  for (const m of command.matchAll(/\brsync\s+([^;&|<>]+)/g)) add(shellOperands(m[1]).at(-1));
  for (const m of command.matchAll(new RegExp(String.raw`\bdd\b[^;&|<>]*?\bof=${SHELL_WORD}`, 'g'))) add(m[1] ?? m[2] ?? m[3]);
  // Extractors write into their target directory: tar x… -C DIR, unzip -d DIR.
  for (const m of command.matchAll(/\b(?:bsd)?tar\s+([^;&|<>]+)/g)) {
    const w = shellWords(m[1]);
    if (!(/^[a-zA-Z]*x/.test(w[0] ?? '') || w.some((x) => /^-[a-zA-Z]*x/.test(x) || x === '--extract' || x === '--get'))) continue;
    w.forEach((x, i) => add(x === '-C' || x === '--directory' ? w[i + 1] : x.startsWith('--directory=') ? x.slice(12) : /^-C./.test(x) ? x.slice(2) : undefined));
  }
  for (const m of command.matchAll(/\bunzip\s+([^;&|<>]+)/g)) {
    const w = shellWords(m[1]);
    w.forEach((x, i) => add(x === '-d' ? w[i + 1] : /^-d./.test(x) ? x.slice(2) : undefined));
  }
  for (const m of command.matchAll(/\bgit\s+(?:checkout|restore)\s+(?:--\s+)?([^;&|<>]+)/g)) shellOperands(m[1]).forEach(add);
  return [...new Set(targets)];
}

export const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'write', 'edit', 'multi_edit', 'notebook_edit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'bash', 'shell', 'exec_command', 'local_shell', 'shell_command']);

function patchPaths(patch) {
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)].map((m) => (m[1] ?? m[2]).trim());
}

/** File paths a tool call would write, for Claude Code (Write/Edit/MultiEdit/NotebookEdit/Bash) and Codex (apply_patch/shell). */
export function writeTargets(toolName, toolInput, { shell = true } = {}) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const strings = Object.values(input).filter((v) => typeof v === 'string');
  const patch = strings.find((s) => s.includes('*** Begin Patch'));
  if (patch) return patchPaths(patch);
  if (WRITE_TOOLS.has(toolName)) return [input.file_path, input.path, input.notebook_path].filter((x) => typeof x === 'string');
  if (shell && SHELL_TOOLS.has(toolName)) {
    const cmd = Array.isArray(input.command) ? input.command.join(' ') : input.command ?? input.cmd;
    return typeof cmd === 'string' ? shellWriteTargets(cmd) : [];
  }
  return [];
}

// Port of src/autonomy/nudge.ts patterns.
const QUESTION_PATTERNS = [
  /\b(should|shall|would you like|do you want|want me to|may i|can i|could you)\b[^.?!]*\?/i,
  /\blet me know\b/i,
  /\b(please )?(confirm|advise|clarify)\b[^.]*\b(before|whether|if|which)\b/i,
  /\bwaiting for (your|further) (input|instructions|confirmation)\b/i,
  /\b(next steps?|remaining work) (would|could) (be|include)\b/i,
  /\bif you('d| would) like\b/i,
  /\bI (can|could) (also|then|next)\b[^.]*\bif\b/i,
];
const HEDGE_PATTERNS = [/\bshould (now )?work\b/i, /\bI believe (this|it) (is|should)\b/i, /\bprobably (works|fixed)\b/i, /\bnot (been )?(tested|verified)\b/i, /\bin theory\b/i];

export function looksLikeHandBack(text) {
  const tail = String(text ?? '').slice(-1500);
  return QUESTION_PATTERNS.some((p) => p.test(tail));
}

export function looksUnverified(text) {
  return HEDGE_PATTERNS.some((p) => p.test(String(text ?? '').slice(-2000)));
}

/** Port of src/autonomy/goal.ts similar(): Jaccard word overlap. */
export function similar(a, b) {
  const words = (x) => new Set(x.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2));
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

export function stableStringify(v) {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : val,
  );
}

export const hash = (v) => createHash('sha1').update(typeof v === 'string' ? v : stableStringify(v)).digest('hex').slice(0, 16);

export function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** Resolve symlinks in the longest existing prefix (macOS /var → /private/var), keeping the non-existent tail. */
export function realish(p) {
  let head = path.resolve(p);
  const tail = [];
  while (!existsSync(head)) {
    const parent = path.dirname(head);
    if (parent === head) return path.resolve(p);
    tail.unshift(path.basename(head));
    head = parent;
  }
  try {
    return path.join(realpathSync(head), ...tail);
  } catch {
    return path.resolve(p);
  }
}

export function relPath(ctx, p) {
  const rawAbs = path.resolve(ctx.input.cwd ?? ctx.projectDir, p);
  const abs = realish(rawAbs);
  const rel = path.relative(realish(ctx.projectDir), abs).split(path.sep).join('/');
  return { abs, rawAbs, rel, inside: !rel.startsWith('..') && !path.isAbsolute(rel) };
}
