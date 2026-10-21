/**
 * Filesystem tools with the invariants production coding harnesses enforce:
 *  - read-before-write/edit (the agent must have seen the current contents)
 *  - staleness detection (file changed on disk since the agent last read it)
 *  - exact-match edits with uniqueness checks and actionable errors
 *  - line-numbered reads with offset/limit paging
 */
import { s } from '../core/schema.ts';
import type { SessionHandle, Tool, ToolContext } from '../core/types.ts';
import { defineTool, fail, ok } from './define.ts';

const READ_STATE = 'fs.readState';

type ReadState = Map<string, { mtimeMs: number }>;

function readState(session: SessionHandle): ReadState {
  let st = session.state.get(READ_STATE) as ReadState | undefined;
  if (!st) {
    st = new Map();
    session.state.set(READ_STATE, st);
  }
  return st;
}

/** Forget which files the agent has read (e.g. after a context reset, so edits require a fresh read). */
export function clearReadState(session: SessionHandle, keep: string[] = []): void {
  const st = readState(session);
  for (const k of [...st.keys()]) if (!keep.includes(k)) st.delete(k);
}

/** Record that the agent has seen the current contents of a file (e.g. rehydrated into context). */
export function markFileSeen(session: SessionHandle, abs: string, mtimeMs: number): void {
  readState(session).set(abs, { mtimeMs });
}

async function markRead(ctx: ToolContext, abs: string): Promise<void> {
  const st = await ctx.env.stat(abs);
  if (st) readState(ctx.session).set(abs, { mtimeMs: st.mtimeMs });
}

async function checkFresh(ctx: ToolContext, abs: string, displayPath: string, requireRead: boolean): Promise<string | null> {
  const st = await ctx.env.stat(abs);
  if (!st) return null; // new file
  const seen = readState(ctx.session).get(abs);
  if (!seen) return requireRead ? `You must read ${displayPath} before modifying it (use the read tool first).` : null;
  if (st.mtimeMs > seen.mtimeMs + 1) return `${displayPath} was modified since you last read it (by a command, another agent, or the user). Read it again before editing.`;
  return null;
}

export interface FsToolOptions {
  /** Enforce read-before-edit + staleness checks. Default true. */
  requireRead?: boolean;
  maxReadLines?: number;
  maxLineChars?: number;
  /**
   * Refuse to overwrite a pre-existing file longer than this many lines (files the agent created in
   * this session are exempt): changes to it go through
   * `edit`/`multi_edit`. Whole-file rewrites cost output tokens, drop code the model didn't
   * reproduce, and can't be reviewed as a diff. Default: no limit.
   */
  maxOverwriteLines?: number;
}

export function readTool(opts: FsToolOptions = {}): Tool {
  const maxLines = opts.maxReadLines ?? 2000;
  const maxLineChars = opts.maxLineChars ?? 2000;
  return defineTool<{ path: string; offset?: number; limit?: number }>({
    name: 'read',
    description: `Read a text file. Returns lines prefixed with 1-based line numbers ("   12\\t..."). Reads up to ${maxLines} lines by default; use offset/limit to page through large files. Reading a directory lists its entries.`,
    inputSchema: s.object({
      path: s.string('File path, absolute or relative to the workspace root'),
      offset: s.optional(s.integer('1-based line to start from', { minimum: 1 })),
      limit: s.optional(s.integer('Maximum number of lines to return', { minimum: 1 })),
    }),
    annotations: { readOnly: true },
    async execute({ path, offset, limit }, ctx) {
      const abs = ctx.env.resolve(path);
      const st = await ctx.env.stat(abs);
      if (!st) return fail(`File not found: ${path}`);
      if (st.isDir) {
        const entries = await ctx.env.listDir(abs);
        return ok(entries.map((e) => (e.isDir ? `${e.name}/` : e.name)).join('\n') || '(empty directory)');
      }
      const text = await ctx.env.readFile(abs);
      await markRead(ctx, abs);
      if (text.length === 0) return ok('(empty file)');
      const lines = text.split('\n');
      const start = Math.max(1, offset ?? 1);
      const count = limit ?? maxLines;
      const slice = lines.slice(start - 1, start - 1 + count);
      // Say so rather than return "": an empty answer reads as "the rest of the file is blank".
      if (!slice.length) return ok(`(offset ${start} is past the end of ${path}: ${lines.length} lines)`, { path: abs, lines: lines.length });
      const width = String(start + slice.length).length;
      const body = slice
        .map((l, i) => `${String(start + i).padStart(Math.max(width, 5))}\t${l.length > maxLineChars ? l.slice(0, maxLineChars) + ' [line truncated]' : l}`)
        .join('\n');
      const remaining = lines.length - (start - 1 + slice.length);
      return ok(remaining > 0 ? `${body}\n\n[${remaining} more lines; continue with offset=${start + slice.length}]` : body, { path: abs, lines: lines.length });
    },
  });
}

const CREATED_KEY = 'fs.createdFiles';

export function writeTool(opts: FsToolOptions = {}): Tool {
  return defineTool<{ path: string; content: string }>({
    name: 'write',
    description: 'Create or overwrite a file with the given content. Prefer `edit` for changes to existing files. Existing files must be read first.',
    inputSchema: s.object({ path: s.string('File path'), content: s.string('Full file content') }),
    annotations: { destructive: false, idempotent: true },
    async execute({ path, content }, ctx) {
      const abs = ctx.env.resolve(path);
      const stale = await checkFresh(ctx, abs, path, opts.requireRead ?? true);
      if (stale) return fail(stale);
      const existed = await ctx.env.exists(abs);
      const created = (ctx.session.state.get(CREATED_KEY) as Set<string> | undefined) ?? new Set<string>();
      // the limit protects files that existed before the session; the agent may regenerate its own new files
      if (existed && opts.maxOverwriteLines !== undefined && !created.has(abs)) {
        const n = (await ctx.env.readFile(abs)).split('\n').length;
        if (n > opts.maxOverwriteLines)
          return fail(`${path} already exists (${n} lines). Change it with \`edit\` (or \`multi_edit\` for several changes) instead of rewriting the whole file; \`write\` is for new files and files of at most ${opts.maxOverwriteLines} lines.`);
      }
      await ctx.env.writeFile(abs, content);
      await markRead(ctx, abs);
      if (!existed) ctx.session.state.set(CREATED_KEY, created.add(abs));
      return ok(`${existed ? 'Overwrote' : 'Created'} ${path} (${content.split('\n').length} lines)`, { path: abs, filesChanged: [abs] });
    },
  });
}

function countOccurrences(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

function nearMissHint(text: string, oldString: string): string {
  const firstLine = oldString.split('\n').find((l) => l.trim().length > 0)?.trim();
  if (!firstLine) return '';
  const lines = text.split('\n');
  const hits: number[] = [];
  lines.forEach((l, i) => {
    if (l.trim() === firstLine || l.includes(firstLine)) hits.push(i + 1);
  });
  if (hits.length) return ` The first line of old_string appears near line(s) ${hits.slice(0, 5).join(', ')} — check whitespace/indentation and surrounding lines.`;
  return ' Re-read the file to get the exact current text.';
}

export function applyEdit(text: string, oldString: string, newString: string, replaceAll = false): { ok: true; text: string; count: number } | { ok: false; error: string } {
  if (oldString === newString) return { ok: false, error: 'old_string and new_string are identical.' };
  if (oldString === '') return { ok: false, error: 'old_string must not be empty (use write to create files).' };
  const n = countOccurrences(text, oldString);
  if (n === 0) return { ok: false, error: `old_string not found.${nearMissHint(text, oldString)}` };
  if (n > 1 && !replaceAll) return { ok: false, error: `old_string matches ${n} locations. Include more surrounding context to make it unique, or set replace_all=true.` };
  const out = replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, () => newString);
  return { ok: true, text: out, count: replaceAll ? n : 1 };
}

export function editTool(opts: FsToolOptions = {}): Tool {
  return defineTool<{ path: string; old_string: string; new_string: string; replace_all?: boolean }>({
    name: 'edit',
    description:
      'Replace an exact string in a file. old_string must match the file exactly (including whitespace) and be unique unless replace_all is true. The file must have been read first.',
    inputSchema: s.object({
      path: s.string('File path'),
      old_string: s.string('Exact text to replace'),
      new_string: s.string('Replacement text'),
      replace_all: s.optional(s.boolean('Replace every occurrence')),
    }),
    async execute({ path, old_string, new_string, replace_all }, ctx) {
      const abs = ctx.env.resolve(path);
      if (!(await ctx.env.exists(abs))) return fail(`File not found: ${path}. Use write to create new files.`);
      const stale = await checkFresh(ctx, abs, path, opts.requireRead ?? true);
      if (stale) return fail(stale);
      const text = await ctx.env.readFile(abs);
      const r = applyEdit(text, old_string, new_string, replace_all);
      if (!r.ok) return fail(`Edit failed for ${path}: ${r.error}`);
      await ctx.env.writeFile(abs, r.text);
      await markRead(ctx, abs);
      return ok(`Edited ${path} (${r.count} replacement${r.count > 1 ? 's' : ''})`, { path: abs, filesChanged: [abs] });
    },
  });
}

export function multiEditTool(opts: FsToolOptions = {}): Tool {
  return defineTool<{ path: string; edits: Array<{ old_string: string; new_string: string; replace_all?: boolean }> }>({
    name: 'multi_edit',
    description: 'Apply several exact-string edits to one file atomically, in order. If any edit fails, none are applied.',
    inputSchema: s.object({
      path: s.string('File path'),
      edits: s.array(
        s.object({ old_string: s.string(), new_string: s.string(), replace_all: s.optional(s.boolean()) }),
        'Edits applied sequentially',
        { minItems: 1 },
      ),
    }),
    async execute({ path, edits }, ctx) {
      const abs = ctx.env.resolve(path);
      if (!(await ctx.env.exists(abs))) return fail(`File not found: ${path}`);
      const stale = await checkFresh(ctx, abs, path, opts.requireRead ?? true);
      if (stale) return fail(stale);
      let text = await ctx.env.readFile(abs);
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        const r = applyEdit(text, e.old_string, e.new_string, e.replace_all);
        if (!r.ok) return fail(`Edit ${i + 1}/${edits.length} failed for ${path}: ${r.error} No edits were applied.`);
        text = r.text;
      }
      await ctx.env.writeFile(abs, text);
      await markRead(ctx, abs);
      return ok(`Applied ${edits.length} edits to ${path}`, { path: abs, filesChanged: [abs] });
    },
  });
}

export function listTool(): Tool {
  return defineTool<{ path?: string }>({
    name: 'ls',
    description: 'List a directory (directories end with /).',
    inputSchema: s.object({ path: s.optional(s.string('Directory path (default: workspace root)')) }),
    annotations: { readOnly: true },
    async execute({ path }, ctx) {
      const abs = ctx.env.resolve(path ?? '.');
      // "(empty)" must mean an empty directory, not a file or a path that does not exist.
      // (The workspace root of an empty in-memory env has no stat entry; it is still a directory.)
      const st = await ctx.env.stat(abs).catch(() => null);
      if (!st && abs !== ctx.env.resolve('.')) return fail(`No such path: ${path}`);
      if (st && !st.isDir) return fail(`${path} is a file, not a directory; use read to see its contents`);
      const entries = await ctx.env.listDir(abs);
      return ok(entries.map((e) => (e.isDir ? `${e.name}/` : e.name)).join('\n') || '(empty)');
    },
  });
}

export function fsTools(opts: FsToolOptions = {}): Tool[] {
  return [readTool(opts), writeTool(opts), editTool(opts), multiEditTool(opts), listTool()];
}
