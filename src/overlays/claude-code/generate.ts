/**
 * Claude Code overlay generator — render an OverlaySpec onto a project's `.claude/` configuration.
 *
 * Produces (research/07 §2.2 hooks config shape, §4.1 permission rules; research/01 §2.1 subagent
 * and skill frontmatter — field names verified against the Claude Code 2.1.270 binary):
 *  - `.claude/hooks/harness-forge/*.mjs` + `config.json` + `manifest.json` (standalone hook scripts)
 *  - `.claude/settings.json` hooks (event → matcher group → command handlers), permissions
 *    allow/ask/deny/defaultMode/additionalDirectories and env — MERGED into the user's file:
 *    harness-forge handlers are identified by their command path, added permission entries and env
 *    keys are recorded in the manifest, user values are never overwritten (conflicts → warnings)
 *  - `.claude/agents/<name>.md` subagents, `.claude/skills/<name>/SKILL.md` skills
 *  - a marker-delimited CLAUDE.md section built from src/prompts/library.ts snippets
 *  - optional `harness/ralph.sh` + `harness/PROMPT.md` + plan template (see ralph.ts)
 *  - a marker-delimited `.gitignore` block for harness state and logs
 *
 * Always plan first: `planClaudeCodeOverlay` returns file operations (create/update/unchanged/skip)
 * with before/after content; `generateClaudeCodeOverlay` applies that plan. Re-running is
 * idempotent (every op `unchanged`). `removeClaudeCodeOverlay` reverses exactly what the manifest
 * says was added. Invalid JSON in an existing settings file aborts the plan (never clobber).
 */
import path from 'node:path';
import {
  applyPlan,
  buildHookConfig,
  buildInstructions,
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
  type OverlaySkill,
  type OverlaySpec,
  type OverlaySubagent,
} from '../spec.ts';
import { ralphDefaults, renderEpisodePrompt, renderPlanTemplate, renderRalphScript, requiredStopBlockCap } from './ralph.ts';

/** Lets `hforge overlay claude-code spec.json` accept a HarnessSpec. */
export { overlaySpecFromHarnessSpec } from '../from-harness-spec.ts';

export const HOOKS_REL = '.claude/hooks/harness-forge';
export const STATE_REL = '.claude/harness-state';
const MANIFEST_REL = `${HOOKS_REL}/manifest.json`;
const SETTINGS_REL = '.claude/settings.json';
const HOOK_MARKER = '/.claude/hooks/harness-forge/';
const GI_BEGIN = '# >>> harness-forge >>>';
const GI_END = '# <<< harness-forge <<<';

export interface SettingsRecord {
  createdFile: boolean;
  hooksKeyCreated: boolean;
  permissionsAdded: { allow: string[]; ask: string[]; deny: string[]; additionalDirectories: string[] };
  defaultModeSet?: string;
  envAdded: Record<string, string>;
}

export interface OverlayManifest {
  version: 1;
  agent: 'claude-code' | 'codex';
  name: string;
  /** Generated user-editable files → sha of the content we wrote. */
  files: Record<string, string>;
  settings?: SettingsRecord;
  createdInstructionFile: boolean;
  createdGitignore: boolean;
}

type HookHandler = { type: 'command'; command: string; timeout?: number };
type HookGroup = { matcher?: string; hooks: HookHandler[] };
type Json = Record<string, any>;

// ---------------------------------------------------------------------------
// Hook registrations
// ---------------------------------------------------------------------------

export function hookCommand(script: string): string {
  return `node "$CLAUDE_PROJECT_DIR/${HOOKS_REL}/${script}" "$CLAUDE_PROJECT_DIR/${HOOKS_REL}/config.json"`;
}

/** Which scripts run on which Claude Code events (all matching handlers run in parallel). */
export function claudeHookRegistrations(spec: OverlaySpec, command: (script: string) => string = hookCommand): Record<string, HookGroup[]> {
  const n = normalizeAutonomy(spec);
  const out: Record<string, HookGroup[]> = {};
  const add = (event: string, script: string, timeout: number, matcher?: string) => (out[event] ??= []).push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: command(script), timeout }] });
  const verifyTimeout = spec.verifiers.reduce((s, v) => s + (v.timeoutSec ?? 600), 0) + 30;

  if (n.killSwitch) add('PreToolUse', 'kill-switch.mjs', 10);
  if (n.protectedPaths.patterns.length) add('PreToolUse', 'protect-paths.mjs', 10, 'Write|Edit|MultiEdit|NotebookEdit|Bash');
  if (n.budget) add('PreToolUse', 'budget.mjs', 10);

  if (n.loopDetect) add('PostToolUse', 'loop-detect.mjs', 10);
  if (n.budget) add('PostToolUse', 'budget.mjs', 10);
  if (n.steer) add('PostToolUse', 'steer.mjs', 10);
  if (n.postEditChecks.length) add('PostToolUse', 'post-edit-check.mjs', n.postEditChecks.reduce((s, c) => s + (c.timeoutSec ?? 60), 0) + 10, 'Write|Edit|MultiEdit');
  if (n.loopDetect) add('PostToolUseFailure', 'loop-detect.mjs', 10);
  if (n.budget) add('PostToolUseFailure', 'budget.mjs', 10);

  if (n.killSwitch) add('UserPromptSubmit', 'kill-switch.mjs', 10);
  if (n.steer) add('UserPromptSubmit', 'steer.mjs', 10);

  if (n.steer) add('Stop', 'steer.mjs', 10);
  if (n.stopGate) add('Stop', 'stop-gate.mjs', verifyTimeout);
  if (n.goal) add('Stop', 'goal-continue.mjs', verifyTimeout);
  if (n.autoContinue) add('Stop', 'auto-continue.mjs', 15);
  if (n.commitOnStop) add('Stop', 'commit-on-stop.mjs', 60);
  if (spec.notify) {
    // Not on Stop: Stop fires for every refused stop in a continuation chain. SessionEnd = the run is over
    // (headless) and Notification covers "waiting for input / permission" in interactive sessions.
    add('SessionEnd', 'notify.mjs', 15);
    add('Notification', 'notify.mjs', 15);
    add('StopFailure', 'notify.mjs', 15);
  }
  return out;
}

// ---------------------------------------------------------------------------
// settings.json merge
// ---------------------------------------------------------------------------

const isOurs = (h: HookHandler | undefined, marker: string) => typeof h?.command === 'string' && h.command.includes(marker);

/** Remove every harness-forge handler (identified by command path) from a settings object. */
export function stripOurHooks(settings: Json, marker = HOOK_MARKER): void {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return;
  for (const event of Object.keys(hooks)) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as HookGroup[]) : null;
    if (!groups) continue;
    const kept = groups
      .map((g) => (Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h, marker)) } : g))
      .filter((g, i) => !(Array.isArray(g?.hooks) && g.hooks.length === 0 && Array.isArray(groups[i]?.hooks) && groups[i].hooks.length > 0));
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
}

export function unapplySettings(settings: Json, rec: SettingsRecord | undefined, marker = HOOK_MARKER): void {
  stripOurHooks(settings, marker);
  if (!rec) return;
  if (rec.hooksKeyCreated && settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
  const perms = settings.permissions;
  if (perms && typeof perms === 'object') {
    for (const k of ['allow', 'ask', 'deny', 'additionalDirectories'] as const) {
      if (!Array.isArray(perms[k])) continue;
      const added = new Set(rec.permissionsAdded[k]);
      perms[k] = perms[k].filter((x: string) => !added.has(x));
      if (!perms[k].length && added.size) delete perms[k];
    }
    if (rec.defaultModeSet && perms.defaultMode === rec.defaultModeSet) delete perms.defaultMode;
    if (!Object.keys(perms).length) delete settings.permissions;
  }
  if (settings.env && typeof settings.env === 'object') {
    for (const [k, v] of Object.entries(rec.envAdded)) if (settings.env[k] === v) delete settings.env[k];
    if (!Object.keys(settings.env).length) delete settings.env;
  }
}

export function applySettings(settings: Json, spec: OverlaySpec, hooks: Record<string, HookGroup[]>, warnings: string[], createdFile: boolean): SettingsRecord {
  const rec: SettingsRecord = { createdFile, hooksKeyCreated: false, permissionsAdded: { allow: [], ask: [], deny: [], additionalDirectories: [] }, envAdded: {} };
  if (Object.keys(hooks).length) {
    if (!settings.hooks || typeof settings.hooks !== 'object') {
      settings.hooks = {};
      rec.hooksKeyCreated = true;
    }
    for (const [event, groups] of Object.entries(hooks)) settings.hooks[event] = [...(Array.isArray(settings.hooks[event]) ? settings.hooks[event] : []), ...groups];
  }
  const p = spec.permissions ?? {};
  const wants = { allow: p.allow ?? [], ask: p.ask ?? [], deny: p.deny ?? [], additionalDirectories: p.additionalDirectories ?? [] };
  if (Object.values(wants).some((l) => l.length) || p.defaultMode) {
    const hadPerms = settings.permissions && typeof settings.permissions === 'object';
    if (!hadPerms) settings.permissions = {};
    const perms = settings.permissions;
    for (const k of ['allow', 'ask', 'deny', 'additionalDirectories'] as const) {
      if (!wants[k].length) continue;
      const cur: string[] = Array.isArray(perms[k]) ? perms[k] : [];
      for (const rule of wants[k]) {
        if (cur.includes(rule)) continue;
        if (k === 'allow' && (perms.deny ?? []).includes(rule)) {
          warnings.push(`permission allow "${rule}" conflicts with an existing deny rule (deny wins); not added.`);
          continue;
        }
        cur.push(rule);
        rec.permissionsAdded[k].push(rule);
      }
      perms[k] = cur;
    }
    if (p.defaultMode) {
      // settings.json accepts default|acceptEdits|auto|dontAsk|plan|bypassPermissions ("manual" is the CLI spelling of "default").
      const mode = p.defaultMode === 'manual' ? 'default' : p.defaultMode;
      if (perms.defaultMode === undefined) {
        perms.defaultMode = mode;
        rec.defaultModeSet = mode;
      } else if (perms.defaultMode !== mode) warnings.push(`permissions.defaultMode is "${perms.defaultMode}" in existing settings; overlay wants "${mode}" — left unchanged.`);
    }
  }
  const env: Record<string, string> = { ...(spec.env ?? {}) };
  const cap = requiredStopBlockCap(spec);
  if (cap > 8 && env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP === undefined) env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = String(cap);
  if (Object.keys(env).length) {
    const hadEnv = settings.env && typeof settings.env === 'object';
    if (!hadEnv) settings.env = {};
    for (const [k, v] of Object.entries(env)) {
      if (settings.env[k] === undefined) {
        settings.env[k] = v;
        rec.envAdded[k] = v;
      } else if (settings.env[k] !== v) warnings.push(`settings env ${k}="${settings.env[k]}" kept (overlay wanted "${v}").`);
    }
    if (!Object.keys(settings.env).length) delete settings.env;
  }
  return rec;
}

function detectIndent(text: string): number {
  const m = text.match(/^[ ]+(?=")/m);
  return m ? m[0].length : 2;
}

// ---------------------------------------------------------------------------
// Markdown renderers
// ---------------------------------------------------------------------------

function yamlValue(v: unknown): string {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  return /^[A-Za-z0-9][A-Za-z0-9 _.,()/*|-]*$/.test(s) && !/:\s|\s#/.test(s) ? s : JSON.stringify(s);
}

export function frontmatter(fields: Record<string, unknown>): string {
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? yamlValue(v.join(', ')) : yamlValue(v)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

/** `.claude/agents/<name>.md` — fields per research/01 §2.1 (name, description, tools, disallowedTools, model, permissionMode, maxTurns, skills, effort, isolation, background, color). */
export function renderSubagent(a: OverlaySubagent): string {
  return `${frontmatter({
    name: a.name,
    description: a.description,
    tools: a.tools,
    disallowedTools: a.disallowedTools,
    model: a.model,
    permissionMode: a.permissionMode,
    maxTurns: a.maxTurns,
    skills: a.skills,
    effort: a.effort,
    isolation: a.isolation,
    background: a.background,
    color: a.color,
  })}\n${a.prompt.trim()}\n`;
}

/** `.claude/skills/<name>/SKILL.md` — frontmatter: name, description, when_to_use, allowed-tools, disable-model-invocation, user-invocable, model. */
export function renderSkill(s: OverlaySkill): string {
  return `${frontmatter({
    name: s.name,
    description: s.description,
    when_to_use: s.whenToUse,
    'allowed-tools': s.allowedTools,
    'disable-model-invocation': s.disableModelInvocation,
    'user-invocable': s.userInvocable,
    model: s.model,
  })}\n${s.body.trim()}\n`;
}

const safeName = (n: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(n)) throw new Error(`invalid subagent/skill name "${n}": use letters, digits, - and _`);
  return n;
};

// ---------------------------------------------------------------------------
// Plan / generate / remove
// ---------------------------------------------------------------------------

async function readManifest(targetDir: string): Promise<OverlayManifest | undefined> {
  const text = await readIfExists(path.join(targetDir, MANIFEST_REL));
  if (!text) return undefined;
  try {
    return JSON.parse(text) as OverlayManifest;
  } catch {
    return undefined;
  }
}

function parseSettings(text: string | null, rel: string): Json {
  if (text === null || !text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch (e) {
    throw new Error(`${rel} is not valid JSON (${(e as Error).message}); refusing to modify it. Fix or move the file and retry.`);
  }
}

export async function planClaudeCodeOverlay(spec: OverlaySpec, targetDir: string): Promise<OverlayPlan> {
  const dir = path.resolve(targetDir);
  const warnings: string[] = [];
  const ops: FileOperation[] = [];
  const prev = await readManifest(dir);
  const prevFiles = prev?.files ?? {};
  const read = (rel: string) => readIfExists(path.join(dir, rel));
  const manifest: OverlayManifest = { version: 1, agent: 'claude-code', name: spec.name, files: {}, createdInstructionFile: false, createdGitignore: false };
  const n = normalizeAutonomy(spec);

  // 1. hook scripts + config
  for (const script of HOOK_SCRIPTS) ops.push(fileOp(`${HOOKS_REL}/${script}`, await read(`${HOOKS_REL}/${script}`), await readHookScript(script), `hook script ${script}`, 0o755));
  const cfg = buildHookConfig(spec, STATE_REL);
  ops.push(fileOp(`${HOOKS_REL}/config.json`, await read(`${HOOKS_REL}/config.json`), JSON.stringify(cfg, null, 2) + '\n', 'hook configuration'));

  // 2. subagents + skills (user-editable; never clobber)
  const wantedFiles = new Set<string>();
  for (const a of spec.subagents ?? []) {
    const rel = `.claude/agents/${safeName(a.name)}.md`;
    const content = renderSubagent(a);
    wantedFiles.add(rel);
    const op = ownedFileOp(rel, await read(rel), content, `subagent ${a.name}`, prevFiles[rel], warnings);
    ops.push(op);
    if (op.action !== 'skip') manifest.files[rel] = sha(content);
  }
  for (const s of spec.skills ?? []) {
    const base = `.claude/skills/${safeName(s.name)}`;
    const entries: Array<[string, string]> = [[`${base}/SKILL.md`, renderSkill(s)], ...Object.entries(s.files ?? {}).map(([f, c]): [string, string] => [`${base}/${f.replace(/^\/+/, '')}`, c])];
    for (const [rel, content] of entries) {
      if (rel.includes('..')) throw new Error(`skill file path escapes the skill directory: ${rel}`);
      wantedFiles.add(rel);
      const op = ownedFileOp(rel, await read(rel), content, `skill ${s.name}`, prevFiles[rel], warnings, rel.endsWith('.sh') ? 0o755 : undefined);
      ops.push(op);
      if (op.action !== 'skip') manifest.files[rel] = sha(content);
    }
  }

  // 3. ralph outer loop
  if (spec.ralph) {
    const r = ralphDefaults(spec.ralph);
    const loop = 'harness/ralph.sh';
    wantedFiles.add(loop);
    const script = renderRalphScript(spec);
    const lop = ownedFileOp(loop, await read(loop), script, 'Ralph outer loop (claude -p per iteration)', prevFiles[loop], warnings, 0o755);
    ops.push(lop);
    if (lop.action !== 'skip') manifest.files[loop] = sha(script);
    const promptText = renderEpisodePrompt(spec);
    wantedFiles.add(r.promptFile);
    const pop = ownedFileOp(r.promptFile, await read(r.promptFile), promptText, 'episode prompt template', prevFiles[r.promptFile], [], undefined);
    ops.push(pop.action === 'skip' ? { ...pop, note: 'kept your edited prompt' } : pop);
    if (pop.action !== 'skip') manifest.files[r.promptFile] = sha(promptText);
    const planBefore = await read(r.planFile);
    if (planBefore === null) ops.push(fileOp(r.planFile, null, renderPlanTemplate(spec), 'plan checklist template (created once, never overwritten)'));
  }

  // 4. stale generated files from a previous spec (only if untouched since generation)
  for (const [rel, h] of Object.entries(prevFiles)) {
    if (wantedFiles.has(rel)) continue;
    const cur = await read(rel);
    if (cur === null) continue;
    if (sha(cur) === h) ops.push({ path: rel, action: 'delete', description: 'no longer part of the overlay', before: cur });
    else warnings.push(`${rel} is no longer generated but was edited; left in place.`);
  }

  // 5. CLAUDE.md section
  const mdBefore = await read('CLAUDE.md');
  const md = upsertSection(mdBefore ?? '', buildInstructions(spec, { agent: 'claude-code', stateDir: STATE_REL, hooksActive: true }));
  manifest.createdInstructionFile = prev ? prev.createdInstructionFile : mdBefore === null;
  ops.push(fileOp('CLAUDE.md', mdBefore, md, 'harness-forge instructions section (marker-delimited)'));

  // 6. .gitignore block
  const giBefore = await read('.gitignore');
  const ignore = [`${STATE_REL}/`, ...(spec.ralph ? [`${ralphDefaults(spec.ralph).logDir}/`, 'harness/NEXT_FINDINGS.md'] : []), n.killSwitch?.file ?? 'AGENT_STOP', ...(n.steer ? [n.steer.file ?? 'STEER.md'] : [])];
  manifest.createdGitignore = prev ? prev.createdGitignore : giBefore === null;
  ops.push(fileOp('.gitignore', giBefore, upsertSection(giBefore ?? '', ignore.join('\n'), GI_BEGIN, GI_END), 'ignore harness state, logs and operator control files'));

  // 7. settings.json merge (last, so scripts exist before hooks activate)
  const settingsBefore = await read(SETTINGS_REL);
  const settings = parseSettings(settingsBefore, SETTINGS_REL);
  unapplySettings(settings, prev?.settings);
  const createdFile = prev?.settings ? prev.settings.createdFile : settingsBefore === null;
  manifest.settings = applySettings(settings, spec, claudeHookRegistrations(spec), warnings, createdFile);
  const settingsText = JSON.stringify(settings, null, settingsBefore ? detectIndent(settingsBefore) : 2) + '\n';
  ops.push(fileOp(SETTINGS_REL, settingsBefore, settingsText, 'hooks, permissions and env merged into existing settings'));

  ops.splice(ops.length - 1, 0, fileOp(MANIFEST_REL, await read(MANIFEST_REL), JSON.stringify(manifest, null, 2) + '\n', 'overlay manifest (enables clean removal)'));
  if (n.goal && !spec.verifiers.length) warnings.push('goal is enabled without verifiers: completion claims (<promise>) are accepted without independent verification.');
  if (requiredStopBlockCap(spec) > 8) warnings.push(`Stop hooks may block up to ${requiredStopBlockCap(spec)} consecutive times; settings env CLAUDE_CODE_STOP_HOOK_BLOCK_CAP is set accordingly (export it too when launching claude from scripts).`);
  return { agent: 'claude-code', targetDir: dir, operations: ops, warnings };
}

export interface GenerateOptions {
  /** Only compute the plan. */
  dryRun?: boolean;
}

export async function generateClaudeCodeOverlay(spec: OverlaySpec, targetDir: string, opts: GenerateOptions = {}): Promise<OverlayPlan> {
  const plan = await planClaudeCodeOverlay(spec, targetDir);
  if (!opts.dryRun) await applyPlan(plan);
  return plan;
}

export async function planRemoveClaudeCodeOverlay(targetDir: string): Promise<OverlayPlan> {
  const dir = path.resolve(targetDir);
  const warnings: string[] = [];
  const ops: FileOperation[] = [];
  const read = (rel: string) => readIfExists(path.join(dir, rel));
  const manifest = await readManifest(dir);
  if (!manifest) warnings.push('no manifest found; removing harness-forge hooks, scripts and marker sections only.');

  const settingsBefore = await read(SETTINGS_REL);
  if (settingsBefore !== null) {
    const settings = parseSettings(settingsBefore, SETTINGS_REL);
    unapplySettings(settings, manifest?.settings);
    if (!Object.keys(settings).length && manifest?.settings?.createdFile) ops.push({ path: SETTINGS_REL, action: 'delete', description: 'settings file created by the overlay', before: settingsBefore });
    else ops.push(fileOp(SETTINGS_REL, settingsBefore, JSON.stringify(settings, null, detectIndent(settingsBefore)) + '\n', 'remove harness-forge hooks, permissions and env'));
  }
  for (const [rel, h] of Object.entries(manifest?.files ?? {})) {
    const cur = await read(rel);
    if (cur === null) continue;
    if (sha(cur) === h) ops.push({ path: rel, action: 'delete', description: 'generated file', before: cur });
    else warnings.push(`${rel} was edited after generation; left in place.`);
  }
  for (const f of [...HOOK_SCRIPTS, 'config.json', 'manifest.json']) {
    const rel = `${HOOKS_REL}/${f}`;
    const cur = await read(rel);
    if (cur !== null) ops.push({ path: rel, action: 'delete', description: 'harness-forge hook runtime', before: cur });
  }
  for (const [rel, begin, end, created] of [
    ['CLAUDE.md', undefined, undefined, manifest?.createdInstructionFile],
    ['.gitignore', GI_BEGIN, GI_END, manifest?.createdGitignore],
  ] as const) {
    const cur = await read(rel);
    if (cur === null) continue;
    const next = upsertSection(cur, null, begin, end);
    if (!next.trim() && created) ops.push({ path: rel, action: 'delete', description: 'file created by the overlay', before: cur });
    else ops.push(fileOp(rel, cur, next, 'remove harness-forge section'));
  }
  if (await read(`${STATE_REL}/events.jsonl`)) warnings.push(`${STATE_REL}/ (run journal, NEEDS_HUMAN notes) was kept; delete it manually if no longer needed.`);
  return { agent: 'claude-code', targetDir: dir, operations: ops, warnings };
}

export async function removeClaudeCodeOverlay(targetDir: string, opts: GenerateOptions = {}): Promise<OverlayPlan> {
  const plan = await planRemoveClaudeCodeOverlay(targetDir);
  if (!opts.dryRun) await applyPlan(plan);
  return plan;
}
