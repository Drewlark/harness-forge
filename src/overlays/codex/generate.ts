/**
 * Codex CLI overlay generator — AGENTS.md section, `.codex/config.toml` managed blocks, optional
 * Claude-format `.codex/hooks.json`, and `harness/codex-loop.sh`.
 *
 * What is (and is not) verified — codex is not installed on the authoring machine, so everything
 * here comes from research, not a live run:
 *  - AGENTS.md: Codex walks root→cwd collecting AGENTS.md (32 KiB budget), research/01 §2.2. We
 *    upsert a marker-delimited section (HTML comments) and never touch the rest of the file.
 *  - config.toml keys `approval_policy` (untrusted|on-request|on-failure|never), `sandbox_mode`
 *    (read-only|workspace-write|danger-full-access), `[sandbox_workspace_write] network_access,
 *    writable_roots`, `model`, `model_reasoning_effort`, `notify` (research/01 §2.2, research/07 §4.1).
 *    TOML is merged without a parser: our top-level keys go in a block at the top of the file (so
 *    they can never fall inside a user table), our tables in a block at the end; any key/table the
 *    user already defines outside our blocks is skipped with a warning.
 *  - hooks: Codex reads `hooks.json` (user and repo `.codex/` layers) with the Claude Code
 *    event → matcher group → handler shape and a mirrored output contract (research/07 §2.4), so
 *    the same hook scripts are reused. Codex tracks per-hook trust by hash: review them with
 *    `/hooks` once. Tool names differ from Claude Code, so tool hooks use no matcher and the
 *    scripts detect write targets for `apply_patch` / shell inputs themselves.
 *  - `notify = [...]` legacy program: receives the event JSON as its last argv (notify.mjs accepts it).
 */
import path from 'node:path';
import { ralphDefaults, renderEpisodePrompt, renderPlanTemplate } from '../claude-code/ralph.ts';
import { stripOurHooks, type OverlayManifest } from '../claude-code/generate.ts';
import {
  applyPlan,
  buildHookConfig,
  buildInstructions,
  escapeRe,
  fileOp,
  HOOK_SCRIPTS,
  normalizeAutonomy,
  ownedFileOp,
  readHookScript,
  readIfExists,
  sha,
  upsertSection,
  type FileOperation,
  type OverlayPlan,
  type OverlaySpec,
} from '../spec.ts';
import { renderCodexLoop } from './loop.ts';

/** Lets `hforge overlay codex spec.json` accept a HarnessSpec. */
export { overlaySpecFromHarnessSpec } from '../from-harness-spec.ts';

export const CODEX_HOOKS_REL = '.codex/hooks/harness-forge';
export const CODEX_STATE_REL = '.codex/harness-state';
const MANIFEST_REL = `${CODEX_HOOKS_REL}/manifest.json`;
const HOOKS_JSON_REL = '.codex/hooks.json';
const CONFIG_REL = '.codex/config.toml';
const MARKER = '/.codex/hooks/harness-forge/';
const TOP_BEGIN = '# >>> harness-forge (top-level keys) >>>';
const TOP_END = '# <<< harness-forge (top-level keys) <<<';
const TAB_BEGIN = '# >>> harness-forge (tables) >>>';
const TAB_END = '# <<< harness-forge (tables) <<<';

interface CodexManifest extends OverlayManifest {
  hooksJson?: { createdFile: boolean; hooksKeyCreated: boolean };
  createdConfig?: boolean;
}

export function codexHookCommand(script: string): string {
  return `d="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"; HFORGE_PROJECT_DIR="$d" node "$d/${CODEX_HOOKS_REL}/${script}" "$d/${CODEX_HOOKS_REL}/config.json"`;
}

type Group = { matcher?: string; hooks: Array<{ type: 'command'; command: string; timeout?: number }> };

/** Codex events per research/07 §2.4: PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, UserPromptSubmit, SubagentStart/Stop, Stop, SessionStart, SessionEnd, Interrupt. */
export function codexHookRegistrations(spec: OverlaySpec): Record<string, Group[]> {
  const n = normalizeAutonomy(spec);
  const out: Record<string, Group[]> = {};
  const add = (event: string, script: string, timeout: number) => (out[event] ??= []).push({ hooks: [{ type: 'command', command: codexHookCommand(script), timeout }] });
  const verifyTimeout = spec.verifiers.reduce((s, v) => s + (v.timeoutSec ?? 600), 0) + 30;
  if (n.killSwitch) add('PreToolUse', 'kill-switch.mjs', 10);
  if (n.protectedPaths.patterns.length) add('PreToolUse', 'protect-paths.mjs', 10);
  if (n.budget) add('PreToolUse', 'budget.mjs', 10);
  if (n.loopDetect) add('PostToolUse', 'loop-detect.mjs', 10);
  if (n.budget) add('PostToolUse', 'budget.mjs', 10);
  if (n.steer) add('PostToolUse', 'steer.mjs', 10);
  if (n.postEditChecks.length) add('PostToolUse', 'post-edit-check.mjs', n.postEditChecks.reduce((s, c) => s + (c.timeoutSec ?? 60), 0) + 10);
  if (n.killSwitch) add('UserPromptSubmit', 'kill-switch.mjs', 10);
  if (n.steer) add('UserPromptSubmit', 'steer.mjs', 10);
  if (n.stopGate) add('Stop', 'stop-gate.mjs', verifyTimeout);
  if (n.goal) add('Stop', 'goal-continue.mjs', verifyTimeout);
  if (n.autoContinue) add('Stop', 'auto-continue.mjs', 15);
  if (n.commitOnStop) add('Stop', 'commit-on-stop.mjs', 60);
  return out;
}

// ---------------------------------------------------------------------------
// TOML helpers (no parser; conservative)
// ---------------------------------------------------------------------------

export function tomlValue(v: unknown): string {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`;
  return JSON.stringify(String(v));
}

/** Top-level keys and table names defined OUTSIDE harness-forge blocks. */
export function tomlUserDefinitions(text: string): { keys: Set<string>; tables: Set<string> } {
  const stripped = [
    [TOP_BEGIN, TOP_END],
    [TAB_BEGIN, TAB_END],
  ].reduce((t, [b, e]) => t.replace(new RegExp(`${escapeRe(b)}[\\s\\S]*?${escapeRe(e)}\\n?`, 'g'), ''), text);
  const keys = new Set<string>();
  const tables = new Set<string>();
  let inTable = false;
  for (const raw of stripped.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?/);
    if (t) {
      inTable = true;
      tables.add(t[1].replace(/["']/g, ''));
      continue;
    }
    const k = line.match(/^([A-Za-z0-9_.\-"']+)\s*=/);
    if (k && !inTable) keys.add(k[1].replace(/["']/g, '').split('.')[0]);
  }
  return { keys, tables };
}

export function renderCodexConfig(existing: string, spec: OverlaySpec, warnings: string[]): string {
  const c = spec.codex ?? {};
  const user = tomlUserDefinitions(existing);
  const top: Array<[string, unknown]> = [];
  const want = (k: string, v: unknown) => {
    if (v === undefined) return;
    if (user.keys.has(k)) warnings.push(`${CONFIG_REL}: "${k}" is already set by you; overlay value ${tomlValue(v)} not applied.`);
    else top.push([k, v]);
  };
  want('approval_policy', c.approvalPolicy);
  want('sandbox_mode', c.sandboxMode);
  want('model', c.model);
  want('model_reasoning_effort', c.reasoningEffort);
  if (spec.notify && c.notifyProgram !== false) want('notify', ['node', `${CODEX_HOOKS_REL}/notify.mjs`, `${CODEX_HOOKS_REL}/config.json`]);
  const tables: string[] = [];
  if ((c.sandboxMode ?? 'workspace-write') === 'workspace-write' && (c.networkAccess !== undefined || c.writableRoots?.length)) {
    if (user.tables.has('sandbox_workspace_write') || user.keys.has('sandbox_workspace_write')) warnings.push(`${CONFIG_REL}: [sandbox_workspace_write] already defined by you; overlay sandbox settings not applied.`);
    else {
      const rows = [`[sandbox_workspace_write]`];
      if (c.networkAccess !== undefined) rows.push(`network_access = ${tomlValue(c.networkAccess)}`);
      if (c.writableRoots?.length) rows.push(`writable_roots = ${tomlValue(c.writableRoots)}`);
      tables.push(rows.join('\n'));
    }
  }
  let text = existing;
  // top-level block must precede every table: remove and re-insert at the very top
  text = upsertSection(text, null, TOP_BEGIN, TOP_END);
  if (top.length) {
    const block = `${TOP_BEGIN}\n${top.map(([k, v]) => `${k} = ${tomlValue(v)}`).join('\n')}\n${TOP_END}\n`;
    text = text.trim() ? `${block}\n${text.replace(/^\n+/, '')}` : block;
  }
  text = upsertSection(text, tables.length ? tables.join('\n\n') : null, TAB_BEGIN, TAB_END);
  return text;
}

// ---------------------------------------------------------------------------
// Plan / generate / remove
// ---------------------------------------------------------------------------

async function readManifest(dir: string): Promise<CodexManifest | undefined> {
  const t = await readIfExists(path.join(dir, MANIFEST_REL));
  try {
    return t ? (JSON.parse(t) as CodexManifest) : undefined;
  } catch {
    return undefined;
  }
}

function parseJsonObject(text: string | null, rel: string): Record<string, any> {
  if (text === null || !text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch (e) {
    throw new Error(`${rel} is not valid JSON (${(e as Error).message}); refusing to modify it.`);
  }
}

export async function planCodexOverlay(spec: OverlaySpec, targetDir: string): Promise<OverlayPlan> {
  const dir = path.resolve(targetDir);
  const warnings: string[] = [];
  const ops: FileOperation[] = [];
  const read = (rel: string) => readIfExists(path.join(dir, rel));
  const prev = await readManifest(dir);
  const manifest: CodexManifest = { version: 1, agent: 'codex', name: spec.name, files: {}, createdInstructionFile: false, createdGitignore: false };
  const hooksEnabled = spec.codex?.hooks ?? true;
  const n = normalizeAutonomy(spec);

  const needScripts = hooksEnabled || !!spec.notify;
  if (needScripts) {
    for (const s of HOOK_SCRIPTS) ops.push(fileOp(`${CODEX_HOOKS_REL}/${s}`, await read(`${CODEX_HOOKS_REL}/${s}`), await readHookScript(s), `hook script ${s}`, 0o755));
    ops.push(fileOp(`${CODEX_HOOKS_REL}/config.json`, await read(`${CODEX_HOOKS_REL}/config.json`), JSON.stringify(buildHookConfig(spec, CODEX_STATE_REL), null, 2) + '\n', 'hook configuration'));
  }

  const wanted = new Set<string>();
  if (spec.ralph) {
    const r = ralphDefaults(spec.ralph);
    for (const [rel, content, desc, mode] of [
      ['harness/codex-loop.sh', renderCodexLoop(spec), 'outer loop (codex exec per iteration)', 0o755],
      [r.promptFile, renderEpisodePrompt(spec).replace('read CLAUDE.md,', 'read AGENTS.md,'), 'episode prompt template', undefined],
    ] as const) {
      wanted.add(rel);
      const op = ownedFileOp(rel, await read(rel), content, desc, prev?.files[rel], warnings, mode);
      ops.push(op);
      if (op.action !== 'skip') manifest.files[rel] = sha(content);
    }
    if ((await read(r.planFile)) === null) ops.push(fileOp(r.planFile, null, renderPlanTemplate(spec), 'plan checklist template (created once)'));
  }
  for (const [rel, h] of Object.entries(prev?.files ?? {})) {
    if (wanted.has(rel)) continue;
    const cur = await read(rel);
    if (cur !== null && sha(cur) === h) ops.push({ path: rel, action: 'delete', description: 'no longer part of the overlay', before: cur });
  }

  const mdBefore = await read('AGENTS.md');
  manifest.createdInstructionFile = prev ? prev.createdInstructionFile : mdBefore === null;
  ops.push(fileOp('AGENTS.md', mdBefore, upsertSection(mdBefore ?? '', buildInstructions(spec, { agent: 'codex', stateDir: CODEX_STATE_REL, hooksActive: hooksEnabled })), 'harness-forge instructions section (marker-delimited)'));

  const cfgBefore = await read(CONFIG_REL);
  manifest.createdConfig = prev?.createdConfig ?? cfgBefore === null;
  const cfgText = renderCodexConfig(cfgBefore ?? '', spec, warnings);
  if (cfgBefore !== null || cfgText.trim()) ops.push(fileOp(CONFIG_REL, cfgBefore, cfgText, 'approval/sandbox/model/notify (managed TOML blocks)'));

  const hooksBefore = await read(HOOKS_JSON_REL);
  const hooksJson = parseJsonObject(hooksBefore, HOOKS_JSON_REL);
  stripOurHooks(hooksJson, MARKER);
  if (prev?.hooksJson?.hooksKeyCreated && hooksJson.hooks && !Object.keys(hooksJson.hooks).length) delete hooksJson.hooks;
  const regs = hooksEnabled ? codexHookRegistrations(spec) : {};
  const hooksRec = { createdFile: prev?.hooksJson?.createdFile ?? hooksBefore === null, hooksKeyCreated: prev?.hooksJson?.hooksKeyCreated ?? false };
  if (Object.keys(regs).length) {
    if (!hooksJson.hooks || typeof hooksJson.hooks !== 'object') {
      hooksJson.hooks = {};
      hooksRec.hooksKeyCreated = true;
    }
    for (const [event, groups] of Object.entries(regs)) hooksJson.hooks[event] = [...(hooksJson.hooks[event] ?? []), ...groups];
  }
  manifest.hooksJson = hooksRec;
  if (Object.keys(hooksJson).length || hooksBefore !== null) ops.push(fileOp(HOOKS_JSON_REL, hooksBefore, JSON.stringify(hooksJson, null, 2) + '\n', 'Claude-format hooks for Codex (review trust with /hooks)'));

  const giBefore = await read('.gitignore');
  manifest.createdGitignore = prev ? prev.createdGitignore : giBefore === null;
  const ignore = [`${CODEX_STATE_REL}/`, ...(spec.ralph ? [`${ralphDefaults(spec.ralph).logDir}/`, 'harness/NEXT_FINDINGS.md'] : []), n.killSwitch?.file ?? 'AGENT_STOP', ...(n.steer ? [n.steer.file ?? 'STEER.md'] : [])];
  ops.push(fileOp('.gitignore', giBefore, upsertSection(giBefore ?? '', ignore.join('\n'), '# >>> harness-forge >>>', '# <<< harness-forge <<<'), 'ignore harness state and logs'));

  ops.push(fileOp(MANIFEST_REL, await read(MANIFEST_REL), JSON.stringify(manifest, null, 2) + '\n', 'overlay manifest'));
  if (hooksEnabled) warnings.push('Codex hooks require a one-time trust review (/hooks) and must not be disabled via [features] hooks = false; hook support was implemented from documentation, not a live Codex run.');
  return { agent: 'codex', targetDir: dir, operations: ops, warnings };
}

export async function generateCodexOverlay(spec: OverlaySpec, targetDir: string, opts: { dryRun?: boolean } = {}): Promise<OverlayPlan> {
  const plan = await planCodexOverlay(spec, targetDir);
  if (!opts.dryRun) await applyPlan(plan);
  return plan;
}

export async function removeCodexOverlay(targetDir: string, opts: { dryRun?: boolean } = {}): Promise<OverlayPlan> {
  const dir = path.resolve(targetDir);
  const warnings: string[] = [];
  const ops: FileOperation[] = [];
  const read = (rel: string) => readIfExists(path.join(dir, rel));
  const manifest = await readManifest(dir);
  const hooksBefore = await read(HOOKS_JSON_REL);
  if (hooksBefore !== null) {
    const h = parseJsonObject(hooksBefore, HOOKS_JSON_REL);
    stripOurHooks(h, MARKER);
    if (manifest?.hooksJson?.hooksKeyCreated && h.hooks && !Object.keys(h.hooks).length) delete h.hooks;
    if (!Object.keys(h).length && manifest?.hooksJson?.createdFile) ops.push({ path: HOOKS_JSON_REL, action: 'delete', description: 'hooks.json created by the overlay', before: hooksBefore });
    else ops.push(fileOp(HOOKS_JSON_REL, hooksBefore, JSON.stringify(h, null, 2) + '\n', 'remove harness-forge hooks'));
  }
  const cfgBefore = await read(CONFIG_REL);
  if (cfgBefore !== null) {
    const next = upsertSection(upsertSection(cfgBefore, null, TOP_BEGIN, TOP_END), null, TAB_BEGIN, TAB_END);
    if (!next.trim() && manifest?.createdConfig) ops.push({ path: CONFIG_REL, action: 'delete', description: 'config.toml created by the overlay', before: cfgBefore });
    else ops.push(fileOp(CONFIG_REL, cfgBefore, next, 'remove harness-forge TOML blocks'));
  }
  for (const [rel, h] of Object.entries(manifest?.files ?? {})) {
    const cur = await read(rel);
    if (cur === null) continue;
    if (sha(cur) === h) ops.push({ path: rel, action: 'delete', description: 'generated file', before: cur });
    else warnings.push(`${rel} was edited after generation; left in place.`);
  }
  for (const f of [...HOOK_SCRIPTS, 'config.json', 'manifest.json']) {
    const rel = `${CODEX_HOOKS_REL}/${f}`;
    const cur = await read(rel);
    if (cur !== null) ops.push({ path: rel, action: 'delete', description: 'harness-forge hook runtime', before: cur });
  }
  for (const [rel, begin, end, created] of [
    ['AGENTS.md', undefined, undefined, manifest?.createdInstructionFile],
    ['.gitignore', '# >>> harness-forge >>>', '# <<< harness-forge <<<', manifest?.createdGitignore],
  ] as const) {
    const cur = await read(rel);
    if (cur === null) continue;
    const next = upsertSection(cur, null, begin, end);
    if (!next.trim() && created) ops.push({ path: rel, action: 'delete', description: 'file created by the overlay', before: cur });
    else ops.push(fileOp(rel, cur, next, 'remove harness-forge section'));
  }
  const plan: OverlayPlan = { agent: 'codex', targetDir: dir, operations: ops, warnings };
  if (!opts.dryRun) await applyPlan(plan);
  return plan;
}
