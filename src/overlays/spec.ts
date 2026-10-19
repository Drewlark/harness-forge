/**
 * OverlaySpec — one declarative description of an autonomy harness, rendered onto an existing
 * production agent (Claude Code or Codex CLI) instead of harness-forge's own Session loop.
 *
 * The same component concepts as src/autonomy (stop gate, goal tracker, auto-continue nudges,
 * integrity guards, stuck detection, budgets, checkpoints, notifications, outer loop) become
 * generated hook scripts, subagents, skills, instruction sections, permission rules and loop
 * scripts. Research basis: research/07 §2.2 (Claude Code hooks), §2.4 (Codex hooks), §4.1
 * (permission rules); research/02 §P1, §P4–P6, §P13–P15, §6.5 (recipes).
 *
 * Also hosts the shared, file-level helpers both generators use: the harness-owned hook config
 * (`buildHookConfig`), instruction sections built from src/prompts/library.ts snippets, marker-
 * delimited section upserts, and the plan/operation model (plan first, then apply).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANTI_REWARD_HACKING,
  AUTONOMOUS_FRAMING,
  BLOCKED_AUDIT,
  COMPLETION_AUDIT,
  CONTEXT_AWARENESS,
  CONTINUATION,
  IMPOSSIBLE_EXIT,
  REPLAN,
  SESSION_START_RITUAL,
} from '../prompts/library.ts';

// ---------------------------------------------------------------------------
// Spec
// ---------------------------------------------------------------------------

export interface OverlayVerifier {
  name: string;
  /** Shell command run from the project root; exit 0 = pass. */
  command: string;
  timeoutSec?: number;
  /** Extra hint appended to failure feedback. */
  hint?: string;
}

export interface AutoContinueSpec {
  maxNudges?: number;
  decisionsFile?: string;
  requireEvidence?: boolean;
}

export interface GoalSpec {
  /** Defaults to OverlaySpec.objective. */
  objective?: string;
  /** Completion token for `<promise>…</promise>`. Default 'COMPLETE'. */
  promise?: string;
  /** Names of OverlaySpec.verifiers that must pass. Default: all. */
  verifiers?: string[];
  maxContinuations?: number;
  maxIdleContinuations?: number;
  allowImpossible?: boolean;
  blockedRepeats?: number;
}

export interface LoopDetectSpec {
  repeatWarn?: number;
  repeatBlock?: number;
  window?: number;
  errorWarn?: number;
  errorBlock?: number;
  streakBlock?: number;
  exemptTools?: string[];
}

export interface BudgetSpec {
  maxWallClockMin?: number;
  maxToolCalls?: number;
  warnAt?: number[];
  graceDenials?: number;
}

export interface PostEditCheckSpec {
  name: string;
  /** Glob relative to the project root, e.g. "**\/*.ts". */
  glob: string;
  /** `{file}` = project-relative path (shell-quoted), `{abs}` = absolute path. */
  command: string;
  timeoutSec?: number;
}

export interface OverlayAutonomy {
  /** Stop gate over `verifiers` (default: on when verifiers exist and goal is off). */
  stopGate?: boolean;
  autoContinue?: boolean | AutoContinueSpec;
  goal?: boolean | GoalSpec;
  /** Cap on consecutive refused stops (stop gate). Default 8 (Claude Code's own block cap). */
  maxStopBlocks?: number;
  /** Names of `verifiers` the stop gate runs. Default: all. */
  stopGateVerifiers?: string[];
  loopDetect?: boolean | LoopDetectSpec;
  budget?: false | BudgetSpec;
  /** Default on. */
  killSwitch?: boolean | { file?: string; halt?: boolean };
  /** Default on. */
  steer?: boolean | { file?: string };
  commitOnStop?: boolean | { messagePrefix?: string; includeUntracked?: boolean };
  postEditChecks?: PostEditCheckSpec[];
}

export type PermissionMode = 'default' | 'manual' | 'acceptEdits' | 'auto' | 'dontAsk' | 'plan' | 'bypassPermissions';

export interface OverlayPermissions {
  defaultMode?: PermissionMode;
  /** Claude Code rule syntax: `Tool` or `Tool(specifier)`, e.g. "Bash(npm run test *)". */
  allow?: string[];
  ask?: string[];
  deny?: string[];
  additionalDirectories?: string[];
}

export interface OverlaySubagent {
  name: string;
  description: string;
  /** System prompt (markdown body). */
  prompt: string;
  tools?: string[];
  disallowedTools?: string[];
  model?: string;
  permissionMode?: PermissionMode;
  maxTurns?: number;
  skills?: string[];
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  isolation?: 'worktree';
  background?: boolean;
  color?: string;
}

export interface OverlaySkill {
  name: string;
  description: string;
  body: string;
  whenToUse?: string;
  allowedTools?: string[];
  disableModelInvocation?: boolean;
  userInvocable?: boolean;
  model?: string;
  /** Extra files inside the skill directory (relative path → content), e.g. scripts/check.sh. */
  files?: Record<string, string>;
}

export type NotifyChannelSpec = { type: 'macos' } | { type: 'webhook'; url: string; headers?: Record<string, string> } | { type: 'ntfy'; url: string } | { type: 'file'; path: string };

export interface OverlayNotify {
  channels: NotifyChannelSpec[];
  minLevel?: 'info' | 'done' | 'warn' | 'error' | 'needs_human';
  title?: string;
}

export interface RalphSpec {
  /** Episode prompt file. Default harness/PROMPT.md (generated from a template if missing). */
  promptFile?: string;
  /** Markdown checklist plan. Default IMPLEMENTATION_PLAN.md (template created if missing). */
  planFile?: string;
  maxIterations?: number;
  /** `--max-budget-usd` per iteration. */
  maxBudgetUsdPerIteration?: number;
  /** Stop the loop when cumulative `total_cost_usd` reaches this. */
  maxTotalUsd?: number;
  /** Total wall clock; fractional hours allowed. */
  maxHours?: number;
  iterationTimeoutMin?: number;
  /** File whose presence stops the loop. Default: the kill switch file, else AGENT_STOP. */
  killFile?: string;
  maxConsecutiveFailures?: number;
  model?: string;
  permissionMode?: PermissionMode;
  /** Commit after each iteration (verified → "verified", else "wip"). Default true. */
  commit?: boolean;
  /** Run `verifiers` after each iteration. Default true. */
  verify?: boolean;
  logDir?: string;
  extraArgs?: string[];
}

export interface OverlaySpec {
  name: string;
  objective?: string;
  /** Extra free-form instructions for CLAUDE.md / AGENTS.md. */
  instructions?: string;
  verifiers: OverlayVerifier[];
  protectedPaths: string[] | { patterns: string[]; allow?: string[]; reason?: string };
  autonomy: OverlayAutonomy;
  permissions?: OverlayPermissions;
  subagents?: OverlaySubagent[];
  skills?: OverlaySkill[];
  notify?: OverlayNotify;
  ralph?: RalphSpec;
  /** Extra settings.json `env` entries (never overwrite user values). */
  env?: Record<string, string>;
  /** Codex-specific knobs (ignored by the Claude Code generator). */
  codex?: CodexSpecOptions;
}

export interface CodexSpecOptions {
  approvalPolicy?: 'untrusted' | 'on-request' | 'on-failure' | 'never';
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  networkAccess?: boolean;
  writableRoots?: string[];
  model?: string;
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  /** Generate `.codex/hooks.json` (Claude-format hooks; research/07 §2.4). Default true. */
  hooks?: boolean;
  /** Wire notify.mjs as the legacy `notify` program. Default: when spec.notify is set. */
  notifyProgram?: boolean;
}

// ---------------------------------------------------------------------------
// Normalization + hook config (the JSON the .mjs scripts read)
// ---------------------------------------------------------------------------

const opt = <T extends object>(v: boolean | T | undefined, dflt: boolean): T | null => (v === undefined ? (dflt ? ({} as T) : null) : v === false ? null : v === true ? ({} as T) : v);

export interface NormalizedAutonomy {
  stopGate: boolean;
  autoContinue: AutoContinueSpec | null;
  goal: GoalSpec | null;
  maxStopBlocks: number;
  stopGateVerifiers?: string[];
  loopDetect: LoopDetectSpec | null;
  budget: BudgetSpec | null;
  killSwitch: { file?: string; halt?: boolean } | null;
  steer: { file?: string } | null;
  commitOnStop: { messagePrefix?: string; includeUntracked?: boolean } | null;
  postEditChecks: PostEditCheckSpec[];
  protectedPaths: { patterns: string[]; allow?: string[]; reason?: string };
}

export function normalizeAutonomy(spec: OverlaySpec): NormalizedAutonomy {
  const a = spec.autonomy ?? {};
  const goal = opt<GoalSpec>(a.goal, false);
  const budget = a.budget ? a.budget : null;
  return {
    goal,
    // goal-continue runs the verifiers itself; registering both would run test suites twice in parallel.
    stopGate: (a.stopGate ?? true) && !goal && spec.verifiers.length > 0,
    autoContinue: opt<AutoContinueSpec>(a.autoContinue, false),
    maxStopBlocks: a.maxStopBlocks ?? 8,
    stopGateVerifiers: a.stopGateVerifiers,
    loopDetect: opt<LoopDetectSpec>(a.loopDetect, false),
    budget: budget && (budget.maxToolCalls || budget.maxWallClockMin) ? budget : null,
    killSwitch: opt(a.killSwitch, true),
    steer: opt(a.steer, true),
    commitOnStop: opt(a.commitOnStop, false),
    postEditChecks: a.postEditChecks ?? [],
    protectedPaths: Array.isArray(spec.protectedPaths) ? { patterns: spec.protectedPaths } : { ...spec.protectedPaths },
  };
}

export const PROMPTS_FOR_HOOKS = {
  continuation: CONTINUATION.text,
  completionAudit: COMPLETION_AUDIT.text,
  blockedAudit: BLOCKED_AUDIT.text,
  impossibleExit: IMPOSSIBLE_EXIT.text,
  antiRewardHacking: ANTI_REWARD_HACKING.text,
  replan: REPLAN.text,
};

/** The config.json consumed by the hook scripts (schema documented in hooks/_lib.mjs). */
export function buildHookConfig(spec: OverlaySpec, stateDir: string): Record<string, unknown> {
  const n = normalizeAutonomy(spec);
  const cfg: Record<string, unknown> = {
    version: 1,
    name: spec.name,
    generatedBy: 'harness-forge',
    stateDir,
    verifiers: spec.verifiers.map((v) => ({ name: v.name, command: v.command, ...(v.timeoutSec ? { timeoutSec: v.timeoutSec } : {}), ...(v.hint ? { hint: v.hint } : {}) })),
    prompts: PROMPTS_FOR_HOOKS,
    stopGate: { enabled: n.stopGate, maxBlocks: n.maxStopBlocks, ...(n.stopGateVerifiers ? { verifiers: n.stopGateVerifiers } : {}) },
    protectedPaths: n.protectedPaths,
  };
  if (n.goal) cfg.goal = { objective: n.goal.objective ?? spec.objective, promise: n.goal.promise ?? 'COMPLETE', ...stripUndef({ ...n.goal, objective: undefined, promise: undefined }), statusFile: `${stateDir}/goal-status.json` };
  if (n.autoContinue) cfg.autoContinue = n.autoContinue;
  if (n.loopDetect) cfg.loopDetect = n.loopDetect;
  if (n.budget) cfg.budget = n.budget;
  if (n.killSwitch) cfg.killSwitch = n.killSwitch;
  if (n.steer) cfg.steer = n.steer;
  if (n.commitOnStop) cfg.commitOnStop = n.commitOnStop;
  if (n.postEditChecks.length) cfg.postEditCheck = { checks: n.postEditChecks };
  if (spec.notify) cfg.notify = { title: spec.name, ...spec.notify };
  return cfg;
}

function stripUndef<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ---------------------------------------------------------------------------
// Instruction section (CLAUDE.md / AGENTS.md)
// ---------------------------------------------------------------------------

export function buildInstructions(spec: OverlaySpec, o: { agent: 'claude-code' | 'codex'; stateDir: string; hooksActive: boolean }): string {
  const n = normalizeAutonomy(spec);
  const parts: string[] = [`## Autonomy harness: ${spec.name}`, `_Generated by harness-forge. Edit the overlay spec and regenerate instead of editing this section._`];
  if (spec.objective) parts.push(`### Objective\n${spec.objective}`);
  if (n.autoContinue || n.goal || spec.ralph) parts.push(AUTONOMOUS_FRAMING.text);
  if (spec.ralph) parts.push(`### Each session\n${SESSION_START_RITUAL.text}`, CONTEXT_AWARENESS.text);
  if (spec.verifiers.length) {
    const how = o.hooksActive && (n.stopGate || n.goal) ? 'They run automatically when you try to finish; if any fail you will receive the failures and must keep working.' : 'Run them yourself before you finish.';
    parts.push(`### Verification\nYour work is verified with: ${spec.verifiers.map((v) => `\`${v.command}\` (${v.name})`).join(', ')}. ${how}`);
  }
  if (n.goal) {
    const token = n.goal.promise ?? 'COMPLETE';
    parts.push(
      `### Goal protocol\nThe objective stays active until it is verified. ${o.hooksActive ? 'Stopping early is refused with a continuation prompt.' : ''} When it is fully achieved, end your final message with \`<promise>${token}</promise>\` (only when true${spec.verifiers.length ? '; the harness re-runs verification and ignores false claims' : ''}). If it is impossible as specified or externally blocked, write \`${o.stateDir}/goal-status.json\` as \`{"status":"impossible"|"blocked","summary":"…","evidence":["…"]}\`.`,
      BLOCKED_AUDIT.text,
      IMPOSSIBLE_EXIT.text,
    );
  } else parts.push(IMPOSSIBLE_EXIT.text);
  if (n.protectedPaths.patterns.length) parts.push(`### Protected paths\nThese paths are protected and must not be modified: ${n.protectedPaths.patterns.map((p) => `\`${p}\``).join(', ')}.${n.protectedPaths.reason ? ` Reason: ${n.protectedPaths.reason.replace(/\.?$/, '.')}` : ''}`);
  parts.push(ANTI_REWARD_HACKING.text);
  const ops: string[] = [];
  if (n.killSwitch && o.hooksActive) ops.push(`If \`${n.killSwitch.file ?? 'AGENT_STOP'}\` exists, an operator has stopped the run: stop immediately.`);
  if (n.steer && o.hooksActive) ops.push(`Operator guidance may arrive as "OPERATOR STEERING" context (from \`${n.steer.file ?? 'STEER.md'}\`); incorporate it and continue.`);
  if (n.autoContinue) ops.push(`Record assumptions and decisions in \`${n.autoContinue.decisionsFile ?? 'DECISIONS.md'}\` instead of asking.`);
  if (ops.length) parts.push(`### Operator controls\n${ops.map((x) => `- ${x}`).join('\n')}`);
  if (spec.instructions) parts.push(spec.instructions);
  return parts.filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------------------
// Marker sections
// ---------------------------------------------------------------------------

export const MD_BEGIN = '<!-- harness-forge:begin -->';
export const MD_END = '<!-- harness-forge:end -->';

/**
 * Insert or replace (in place) a marker-delimited section; idempotent. `null` body removes it.
 * Everything outside the markers is preserved byte-for-byte.
 */
export function upsertSection(existing: string, body: string | null, begin = MD_BEGIN, end = MD_END): string {
  const one = new RegExp(`${escapeRe(begin)}[\\s\\S]*?${escapeRe(end)}\\n?`);
  if (body === null) {
    if (!one.test(existing)) return existing;
    const out = existing.replace(new RegExp(`\\n*${escapeRe(begin)}[\\s\\S]*?${escapeRe(end)}\\n?`, 'g'), '\n').replace(/^\n+/, '');
    return out.trim() ? out.replace(/\n+$/, '\n') : '';
  }
  const block = `${begin}\n${body.trim()}\n${end}\n`;
  if (one.test(existing)) return existing.replace(one, () => block);
  const base = existing.replace(/\n+$/, '');
  return base ? `${base}\n\n${block}` : block;
}

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Plan / apply
// ---------------------------------------------------------------------------

export interface FileOperation {
  /** Path relative to the target directory (posix separators). */
  path: string;
  action: 'create' | 'update' | 'delete' | 'unchanged' | 'skip';
  description: string;
  content?: string;
  before?: string;
  mode?: number;
  /** Why an op was skipped (user-modified file, conflicting setting, …). */
  note?: string;
}

export interface OverlayPlan {
  agent: 'claude-code' | 'codex';
  targetDir: string;
  operations: FileOperation[];
  warnings: string[];
}

export const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** Build a create/update/unchanged op for a fully generated file. */
export function fileOp(rel: string, before: string | null, content: string, description: string, mode?: number): FileOperation {
  return { path: rel, action: before === null ? 'create' : before === content ? 'unchanged' : 'update', description, content, before: before ?? undefined, mode };
}

/**
 * Generated file the user may edit (agents, skills, templates): update only when the current
 * content is what we generated last time (hash in the manifest); never clobber user edits.
 */
export function ownedFileOp(rel: string, before: string | null, content: string, description: string, previousHash: string | undefined, warnings: string[], mode?: number): FileOperation {
  if (before === null || before === content) return fileOp(rel, before, content, description, mode);
  if (previousHash && sha(before) === previousHash) return fileOp(rel, before, content, description, mode);
  warnings.push(`${rel} exists and was not generated by harness-forge (or was edited); left untouched.`);
  return { path: rel, action: 'skip', description, note: 'user-owned or user-modified' };
}

export async function applyPlan(plan: OverlayPlan): Promise<void> {
  for (const op of plan.operations) {
    const abs = path.join(plan.targetDir, op.path);
    if (op.action === 'create' || op.action === 'update') {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, op.content ?? '', op.mode ? { mode: op.mode } : undefined);
    } else if (op.action === 'delete') {
      await rm(abs, { force: true });
      await pruneEmptyDirs(path.dirname(abs), plan.targetDir);
    }
  }
}

async function pruneEmptyDirs(dir: string, stop: string): Promise<void> {
  let d = dir;
  while (d.startsWith(stop) && d !== stop) {
    try {
      if ((await readdir(d)).length) return;
      await rmdir(d);
    } catch {
      return;
    }
    d = path.dirname(d);
  }
}

/** Human-readable plan with a compact line diff for updates. */
export function formatPlan(plan: OverlayPlan): string {
  const lines = [`harness-forge ${plan.agent} overlay plan for ${plan.targetDir}`];
  for (const op of plan.operations) {
    if (op.action === 'unchanged') continue;
    lines.push(`  ${op.action.padEnd(9)} ${op.path} — ${op.description}${op.note ? ` (${op.note})` : ''}`);
    if (op.action === 'update' && op.before !== undefined && op.content !== undefined) lines.push(...lineDiff(op.before, op.content).map((l) => `      ${l}`));
  }
  const unchanged = plan.operations.filter((o) => o.action === 'unchanged').length;
  if (unchanged) lines.push(`  (${unchanged} file(s) unchanged)`);
  for (const w of plan.warnings) lines.push(`  warning: ${w}`);
  return lines.join('\n');
}

/** Minimal LCS-free diff: lines removed/added (multiset), capped. Good enough for a review summary. */
export function lineDiff(before: string, after: string, max = 40): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const count = new Map<string, number>();
  for (const l of b) count.set(l, (count.get(l) ?? 0) + 1);
  const removed: string[] = [];
  for (const l of a) {
    const c = count.get(l) ?? 0;
    if (c > 0) count.set(l, c - 1);
    else removed.push(`- ${l}`);
  }
  const countA = new Map<string, number>();
  for (const l of a) countA.set(l, (countA.get(l) ?? 0) + 1);
  const added: string[] = [];
  for (const l of b) {
    const c = countA.get(l) ?? 0;
    if (c > 0) countA.set(l, c - 1);
    else added.push(`+ ${l}`);
  }
  const out = [...removed, ...added];
  return out.length > max ? [...out.slice(0, max), `… ${out.length - max} more changed line(s)`] : out;
}

export function hookScriptsDir(): string {
  return fileURLToPath(new URL('./claude-code/hooks/', import.meta.url));
}

export const HOOK_SCRIPTS = ['_lib.mjs', 'stop-gate.mjs', 'goal-continue.mjs', 'auto-continue.mjs', 'protect-paths.mjs', 'kill-switch.mjs', 'steer.mjs', 'loop-detect.mjs', 'budget.mjs', 'commit-on-stop.mjs', 'post-edit-check.mjs', 'notify.mjs'] as const;

export async function readHookScript(name: string): Promise<string> {
  return readFile(path.join(hookScriptsDir(), name), 'utf8');
}

export function exists(p: string): boolean {
  return existsSync(p);
}

/** Shell-quote for generated bash. */
export const sq = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;
