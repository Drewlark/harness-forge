/**
 * Agent Skills loader with progressive disclosure.
 *
 * Standard (agentskills.io, research/03 §4.6): `skill-name/SKILL.md` + optional
 * `scripts/`, `references/`, `assets/`; frontmatter `name` (1–64 chars,
 * lowercase/digits/hyphens, matches the directory), `description` (≤1024 chars,
 * what + when), optional `license`, `compatibility`, `metadata`, experimental
 * `allowed-tools`; Claude Code adds `when_to_use` and `disable-model-invocation`
 * (research/01 §2.1).
 *
 * Progressive disclosure (research/06 §4.3, research/01 T20):
 *  - L1: name + description listed in a budgeted system section (Claude Code:
 *    ~1% of context, entries capped at 1,536 chars). Frozen per epoch → cache-safe.
 *  - L2: the `skill` tool returns the SKILL.md body as a tool result (appended,
 *    never spliced into the prefix). Head-truncated because the most important
 *    instructions belong at the top.
 *  - L3: bundled files are listed and read on demand (read tool, or `skill` with `file`).
 *
 * Skills are procedural memory written by humans or agents and may come from
 * third parties: treat them as project-tier content, `allowed-tools` is advisory
 * (surfaced to the model and in `Skill.allowedTools` for a permission hook to enforce).
 */
import fs from 'node:fs';
import path from 'node:path';
import { s } from '../core/schema.ts';
import type { HarnessPlugin, Tool } from '../core/types.ts';
import { defineTool, fail, ok } from '../tools/define.ts';
import { asStringList, parseFrontmatter } from './frontmatter.ts';
import { jailPath, toPosix, truncateHead } from './util.ts';

export interface Skill {
  name: string;
  description: string;
  whenToUse?: string;
  allowedTools: string[];
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  /** Hidden from the model listing (user-invocable only). */
  disableModelInvocation: boolean;
  /** Absolute skill directory. */
  dir: string;
  /** Absolute SKILL.md path. */
  file: string;
  frontmatter: Record<string, unknown>;
}

export interface LoadSkillsResult {
  skills: Skill[];
  warnings: string[];
}

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Parse one SKILL.md. Returns null (with warnings) if it is unusable. */
export function parseSkillFile(file: string, warnings: string[] = []): Skill | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    warnings.push(`${file}: unreadable (${(e as Error).message})`);
    return null;
  }
  const fm = parseFrontmatter(text);
  for (const err of fm.errors) warnings.push(`${file}: ${err}`);
  const dir = path.dirname(file);
  const dirName = path.basename(dir);
  const name = typeof fm.data.name === 'string' && fm.data.name.trim() ? fm.data.name.trim() : dirName;
  const description = fm.data.description == null ? '' : String(fm.data.description).trim();
  if (!description) {
    warnings.push(`${file}: missing required "description"; skill skipped`);
    return null;
  }
  if (!NAME_RE.test(name) || name.length > 64) warnings.push(`${file}: name "${name}" should be 1-64 lowercase letters, digits and hyphens`);
  if (fm.data.name && name !== dirName) warnings.push(`${file}: name "${name}" does not match directory "${dirName}"`);
  if (description.length > 1024) warnings.push(`${file}: description is ${description.length} chars (spec limit 1024)`);
  const meta = fm.data.metadata;
  return {
    name,
    description,
    whenToUse: fm.data.when_to_use != null ? String(fm.data.when_to_use).trim() : undefined,
    allowedTools: asStringList(fm.data['allowed-tools'] ?? fm.data.allowed_tools, true),
    license: fm.data.license != null ? String(fm.data.license) : undefined,
    compatibility: fm.data.compatibility != null ? String(fm.data.compatibility) : undefined,
    metadata: meta && typeof meta === 'object' && !Array.isArray(meta) ? Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, String(v)])) : undefined,
    disableModelInvocation: fm.data['disable-model-invocation'] === true,
    dir,
    file,
    frontmatter: fm.data,
  };
}

/** Dirent type that follows symlinks (Dirent.isFile/isDirectory are false for links). */
function entryKind(dir: string, e: fs.Dirent): 'file' | 'dir' | undefined {
  if (e.isFile()) return 'file';
  if (e.isDirectory()) return 'dir';
  if (!e.isSymbolicLink()) return undefined;
  const st = fs.statSync(path.join(dir, e.name), { throwIfNoEntry: false });
  return st?.isFile() ? 'file' : st?.isDirectory() ? 'dir' : undefined;
}

/**
 * Discover skills in `dirs` (priority order; first definition of a name wins).
 * Each dir may itself be a skill (contains SKILL.md) or contain skill subdirectories
 * (searched up to `maxDepth` levels, default 2, so `skills/<group>/<skill>/SKILL.md` works).
 */
export function loadSkills(dirs: string | string[], opts: { maxDepth?: number } = {}): LoadSkillsResult {
  const warnings: string[] = [];
  const skills: Skill[] = [];
  const seen = new Map<string, string>();
  const maxDepth = opts.maxDepth ?? 2;
  const visited = new Set<string>(); // real paths, so symlink cycles/aliases are walked once
  const visit = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      const real = fs.realpathSync(dir);
      if (visited.has(real)) return;
      visited.add(real);
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const skillFile = entries.find((e) => e.name === 'SKILL.md' && entryKind(dir, e) === 'file');
    if (skillFile) {
      const skill = parseSkillFile(path.join(dir, 'SKILL.md'), warnings);
      if (!skill) return;
      const prev = seen.get(skill.name);
      if (prev) warnings.push(`${skill.file}: duplicate skill name "${skill.name}" (already loaded from ${prev}); skipped`);
      else {
        seen.set(skill.name, skill.file);
        skills.push(skill);
      }
      return; // skills don't nest
    }
    if (depth >= maxDepth) return;
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.name.startsWith('.') && e.name !== 'node_modules' && entryKind(dir, e) === 'dir') visit(path.join(dir, e.name), depth + 1);
    }
  };
  for (const d of Array.isArray(dirs) ? dirs : [dirs]) {
    const abs = path.resolve(d);
    if (!fs.existsSync(abs)) continue;
    visit(abs, 0);
  }
  return { skills, warnings };
}

/** Read the SKILL.md body (frontmatter stripped), fresh from disk. */
export function readSkillBody(skill: Skill): string {
  return parseFrontmatter(fs.readFileSync(skill.file, 'utf8')).body;
}

/** Bundled files relative to the skill dir (excluding SKILL.md), breadth-limited. */
export function listSkillFiles(skill: Skill, maxFiles = 200): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  let truncated = false;
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || truncated) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (e.isFile() && abs !== skill.file) {
        if (files.length >= maxFiles) {
          truncated = true;
          return;
        }
        files.push(toPosix(path.relative(skill.dir, abs)));
      }
    }
  };
  walk(skill.dir, 0);
  return { files, truncated };
}

function oneLine(sText: string): string {
  return sText.replace(/\s+/g, ' ').trim();
}

/** Render the L1 listing within a character budget (descriptions shortened first, then entries dropped). */
export function renderSkillListing(skills: Skill[], opts: { budgetChars?: number; maxEntryChars?: number; toolName?: string } = {}): string {
  const budget = opts.budgetChars ?? 8_000;
  const maxEntry = opts.maxEntryChars ?? 1_536;
  const toolName = opts.toolName ?? 'skill';
  const visible = skills.filter((sk) => !sk.disableModelInvocation);
  if (!visible.length) return '';
  const header = `# Skills\nSkills are packaged instructions (and sometimes scripts or reference files) for specific kinds of tasks. When a task matches a skill's description, call the \`${toolName}\` tool with the skill name before starting that work to load its full instructions; then read bundled files only as needed.\n`;
  const entry = (sk: Skill, cap: number) => {
    const extra = sk.whenToUse ? ` When to use: ${oneLine(sk.whenToUse)}` : '';
    let line = `- ${sk.name}: ${oneLine(sk.description)}${extra}`;
    if (line.length > cap) line = `${line.slice(0, Math.max(sk.name.length + 4, cap - 1))}…`;
    return line;
  };
  let cap = maxEntry;
  let lines = visible.map((sk) => entry(sk, cap));
  const total = () => header.length + lines.reduce((a, l) => a + l.length + 1, 0);
  while (total() > budget && cap > 120) {
    cap = Math.floor(cap * 0.7);
    lines = visible.map((sk) => entry(sk, cap));
  }
  let dropped = 0;
  while (total() > budget && lines.length > 1) {
    lines.pop();
    dropped++;
  }
  const note = dropped ? `\n(${dropped} more skill(s) not listed for space; call \`${toolName}\` with name "?" to list all.)` : '';
  return `${header}${lines.join('\n')}${note}`;
}

export interface SkillToolOptions {
  toolName?: string;
  /** Max characters of a SKILL.md body returned (head kept). Default 20,000 (~5K tokens). */
  maxBodyChars?: number;
  maxFiles?: number;
}

export function skillTool(skills: Skill[], opts: SkillToolOptions = {}): Tool {
  const byName = new Map(skills.map((sk) => [sk.name, sk]));
  const maxBody = opts.maxBodyChars ?? 20_000;
  const maxFiles = opts.maxFiles ?? 100;
  return defineTool<{ name: string; file?: string }>({
    name: opts.toolName ?? 'skill',
    description:
      'Load a skill listed in the system prompt. Returns the skill\'s full instructions and a list of its bundled files. Call it before starting a task that matches the skill\'s description. To read one bundled file (reference docs, templates, scripts), pass `file` with its path relative to the skill directory; scripts are meant to be executed, not read, unless you need to modify them. Pass name "?" to list all available skills.',
    inputSchema: s.object({
      name: s.string('Skill name exactly as listed'),
      file: s.optional(s.string('Optional bundled file path relative to the skill directory')),
    }),
    annotations: { readOnly: true, parallelSafe: true, idempotent: true, effect: 'none' },
    async execute({ name, file }, ctx) {
      if (name === '?' || name === '*') {
        const list = skills.filter((sk) => !sk.disableModelInvocation).map((sk) => `- ${sk.name}: ${oneLine(sk.description)}`);
        return ok(list.length ? list.join('\n') : '(no skills available)');
      }
      const skill = byName.get(name);
      if (!skill || skill.disableModelInvocation) {
        const names = skills.filter((sk) => !sk.disableModelInvocation).map((sk) => sk.name);
        return fail(`Unknown skill "${name}". Available skills: ${names.join(', ') || '(none)'}.`);
      }
      if (file) {
        let abs: string;
        try {
          abs = jailPath(skill.dir, file);
        } catch (e) {
          return fail(`Cannot read "${file}": ${(e as Error).message}. Use a path relative to the skill directory.`);
        }
        let buf: Buffer;
        try {
          buf = fs.readFileSync(abs);
        } catch {
          const { files } = listSkillFiles(skill, maxFiles);
          return fail(`File "${file}" not found in skill "${name}". Bundled files: ${files.join(', ') || '(none)'}.`);
        }
        if (buf.subarray(0, 8000).includes(0)) return fail(`"${file}" is a binary file (${buf.length} bytes); it cannot be shown as text.`);
        const { text } = truncateHead(buf.toString('utf8'), maxBody, 'file truncated');
        return ok(text, { skill: name, path: abs });
      }
      let body: string;
      try {
        body = readSkillBody(skill);
      } catch (e) {
        return fail(`Skill "${name}" could not be read from ${skill.file}: ${(e as Error).message}`);
      }
      const { text, truncated } = truncateHead(body.trim(), maxBody, 'skill body truncated');
      const { files, truncated: moreFiles } = listSkillFiles(skill, maxFiles);
      const parts = [`<skill name="${skill.name}" dir="${skill.dir}">`, text, '</skill>'];
      if (files.length) {
        parts.push(
          `\nBundled files (paths relative to ${skill.dir}; read on demand with the read tool or ${opts.toolName ?? 'skill'}(name, file)):\n${files.map((f) => `- ${f}`).join('\n')}${moreFiles ? '\n- …(more files not listed)' : ''}`,
        );
      }
      if (skill.allowedTools.length) parts.push(`\nThis skill expects these tools: ${skill.allowedTools.join(', ')}.`);
      const loaded = (ctx.session.state.get('skills.loaded') as Set<string> | undefined) ?? new Set<string>();
      loaded.add(skill.name);
      ctx.session.state.set('skills.loaded', loaded);
      ctx.session.emit({ type: 'custom', sessionId: ctx.session.id, agentPath: ctx.session.agentPath, ts: Date.now(), name: 'skill.loaded', data: { name: skill.name, truncated, file: skill.file } });
      return ok(parts.join('\n'), { skill: skill.name, truncated, files: files.length });
    },
  });
}

export interface SkillsPluginOptions extends SkillToolOptions {
  dirs: string | string[];
  /** Character budget of the L1 listing. Default 8,000 (~1% of a 200K window). */
  budgetChars?: number;
  maxEntryChars?: number;
  /** System section order (default 400). */
  order?: number;
}

/**
 * Skills plugin: L1 listing as a system section + the `skill` tool.
 * Skills are discovered once when the plugin is created (before the session
 * freezes its prefix). Returns an empty plugin when no skills are found.
 */
export function skillsPlugin(opts: SkillsPluginOptions): HarnessPlugin & { skills: Skill[]; warnings: string[] } {
  const { skills, warnings } = loadSkills(opts.dirs);
  const listing = renderSkillListing(skills, opts);
  const plugin: HarnessPlugin & { skills: Skill[]; warnings: string[] } = { name: 'skills', skills, warnings };
  if (!listing) return plugin;
  plugin.tools = [skillTool(skills, opts)];
  plugin.systemSections = [{ id: 'skills', order: opts.order ?? 400, text: listing }];
  if (warnings.length) {
    plugin.setup = (session) => {
      session.emit({ type: 'log', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), level: 'warn', message: `skills: ${warnings.length} warning(s)`, data: warnings });
    };
  }
  return plugin;
}
