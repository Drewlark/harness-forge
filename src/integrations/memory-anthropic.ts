/**
 * Anthropic `memory_20250818` client-side memory tool mapped onto the file memory store.
 *
 * Command set and result/error strings follow the @anthropic-ai/sdk reference
 * implementation (BetaLocalFilesystemMemoryTool): view (directories 2 levels deep,
 * files with 6-width line numbers, optional view_range), create (no overwrite),
 * str_replace (must be unique), insert, delete, rename (no overwrite) — all under
 * `/memories` (research/06 §5.2). Edits write exactly the edited text (no frontmatter
 * rewrite or `modified` stamp, so line numbers the model saw stay valid); top-level
 * `.md` files are mirrored into MEMORY.md so the neutral index stays current.
 * `tool({ readOnly: true })` exposes only `view`.
 *
 * With the Anthropic API the tool can be declared natively as
 * `{ type: 'memory_20250818', name: 'memory' }`; `tool()` exposes the same schema as a
 * regular harness tool so it works with any provider.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { s } from '../core/schema.ts';
import type { Tool } from '../core/types.ts';
import { defineTool, fail, ok } from '../tools/define.ts';
import { MEMORY_DIR_MODE as DIR_MODE, MEMORY_FILE_MODE as FILE_MODE, MEMORY_INDEX_FILE as INDEX, MEMORY_WRITE_POLICY, MemoryStore, atomicWrite, numberedLines } from './memory-store.ts';
import { toPosix } from './util.ts';

export type AnthropicMemoryCommand =
  | { command: 'view'; path: string; view_range?: number[] }
  | { command: 'create'; path: string; file_text: string }
  | { command: 'str_replace'; path: string; old_str: string; new_str: string }
  | { command: 'insert'; path: string; insert_line: number; insert_text: string }
  | { command: 'delete'; path: string }
  | { command: 'rename'; old_path: string; new_path: string };

function formatSize(bytes: number): string {
  if (bytes === 0) return '0B';
  const units = ['B', 'K', 'M', 'G'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return (v % 1 === 0 ? String(v) : v.toFixed(1)) + units[i];
}

/**
 * Handler for Anthropic's client-side memory tool. Throws Errors with the reference
 * implementation's messages (return them to the model as `is_error` results).
 * Top-level `.md` files are mirrored into MEMORY.md so the neutral index stays current.
 */
export function anthropicMemoryToolHandler(storeOrDir: MemoryStore | string, opts: { maxViewChars?: number } = {}) {
  const store = typeof storeOrDir === 'string' ? new MemoryStore(storeOrDir) : storeOrDir;
  const maxView = opts.maxViewChars ?? 16_000;
  const toAbs = (memoryPath: string): string => {
    if (typeof memoryPath !== 'string' || (memoryPath !== '/memories' && !memoryPath.startsWith('/memories/'))) throw new Error(`Path must start with /memories, got: ${memoryPath}`);
    const rel = memoryPath.slice('/memories'.length).replace(/^\/+/, '');
    try {
      return rel ? store.resolve(rel) : store.dir;
    } catch {
      throw new Error(`Path ${memoryPath} would escape /memories directory`);
    }
  };
  const syncIndex = async (abs: string) => {
    const rel = toPosix(path.relative(store.dir, abs));
    if (rel.includes('/') || !rel.endsWith('.md') || rel === INDEX) return;
    const e = await store.read(rel);
    if (e) await store.upsertIndexLine(e);
  };

  async function execute(cmd: AnthropicMemoryCommand): Promise<string> {
    await fsp.mkdir(store.dir, { recursive: true, mode: DIR_MODE });
    switch (cmd.command) {
      case 'view': {
        const abs = toAbs(cmd.path);
        const st = await fsp.stat(abs).catch(() => null);
        if (!st) throw new Error(`The path ${cmd.path} does not exist. Please provide a valid path.`);
        if (st.isDirectory()) {
          const items: string[] = [];
          const walk = async (dir: string, rel: string, depth: number) => {
            if (depth > 2) return;
            for (const name of (await fsp.readdir(dir)).sort()) {
              if (name.startsWith('.') || name === 'node_modules') continue;
              const p = path.join(dir, name);
              const ist = await fsp.stat(p).catch(() => null);
              if (!ist) continue;
              const r = rel ? `${rel}/${name}` : name;
              if (ist.isDirectory()) {
                items.push(`${formatSize(ist.size)}\t${cmd.path.replace(/\/$/, '')}/${r}/`);
                if (depth < 2) await walk(p, r, depth + 1);
              } else if (ist.isFile()) items.push(`${formatSize(ist.size)}\t${cmd.path.replace(/\/$/, '')}/${r}`);
            }
          };
          await walk(abs, '', 1);
          return `Here're the files and directories up to 2 levels deep in ${cmd.path}, excluding hidden items and node_modules:\n${[`${formatSize(st.size)}\t${cmd.path}`, ...items].join('\n')}`;
        }
        const lines = (await fsp.readFile(abs, 'utf8')).split('\n');
        let start = 1;
        let shown = lines;
        const ranged = !!cmd.view_range && cmd.view_range.length === 2;
        if (ranged) {
          const s0 = Math.max(1, cmd.view_range![0]) - 1;
          const e0 = cmd.view_range![1] === -1 ? lines.length : cmd.view_range![1];
          shown = lines.slice(s0, e0);
          start = s0 + 1;
        }
        let out = numberedLines(shown.join('\n'), start);
        let note = '';
        if (out.length > maxView) {
          out = out.slice(0, maxView);
          note = `\n[Output truncated at ${maxView} characters; use view_range to see the rest.]`;
        }
        return `Here's the content of ${cmd.path} with line numbers:\n${out}${note}`;
      }
      case 'create': {
        const abs = toAbs(cmd.path);
        if (abs === store.dir) throw new Error(`Cannot create a file at ${cmd.path}`);
        await fsp.mkdir(path.dirname(abs), { recursive: true, mode: DIR_MODE });
        try {
          await fsp.writeFile(abs, cmd.file_text, { encoding: 'utf8', mode: FILE_MODE, flag: 'wx' });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`File ${cmd.path} already exists`);
          throw e;
        }
        await syncIndex(abs);
        return `File created successfully at: ${cmd.path}`;
      }
      case 'str_replace': {
        const abs = toAbs(cmd.path);
        const st = await fsp.stat(abs).catch(() => null);
        if (!st) throw new Error(`The path ${cmd.path} does not exist. Please provide a valid path.`);
        if (!st.isFile()) throw new Error(`The path ${cmd.path} is not a file.`);
        const content = await fsp.readFile(abs, 'utf8');
        const lines = content.split('\n');
        const matching = lines.map((l, i) => (l.includes(cmd.old_str) ? i + 1 : 0)).filter(Boolean);
        const occurrences = cmd.old_str ? content.split(cmd.old_str).length - 1 : 0;
        if (occurrences === 0) throw new Error(`No replacement was performed, old_str \`${cmd.old_str}\` did not appear verbatim in ${cmd.path}.`);
        if (occurrences > 1) throw new Error(`No replacement was performed. Multiple occurrences of old_str \`${cmd.old_str}\` in lines: ${matching.join(', ')}. Please ensure it is unique`);
        const next = content.replace(cmd.old_str, () => cmd.new_str);
        await atomicWrite(abs, next);
        await syncIndex(abs);
        const final = next;
        const pos = cmd.new_str ? final.indexOf(cmd.new_str) : -1;
        const at = pos >= 0 ? final.slice(0, pos).split('\n').length - 1 : (matching[0] ?? 1) - 1;
        const newLines = final.split('\n');
        const from = Math.max(0, at - 2);
        const snippet = newLines.slice(from, Math.min(newLines.length, at + 3)).join('\n');
        return `The memory file has been edited. Here is the snippet showing the change (with line numbers):\n${numberedLines(snippet, from + 1)}`;
      }
      case 'insert': {
        const abs = toAbs(cmd.path);
        const st = await fsp.stat(abs).catch(() => null);
        if (!st) throw new Error(`The path ${cmd.path} does not exist. Please provide a valid path.`);
        if (!st.isFile()) throw new Error(`The path ${cmd.path} is not a file.`);
        const lines = (await fsp.readFile(abs, 'utf8')).split('\n');
        if (!Number.isInteger(cmd.insert_line) || cmd.insert_line < 0 || cmd.insert_line > lines.length) {
          throw new Error(`Invalid \`insert_line\` parameter: ${cmd.insert_line}. It should be within the range of lines of the file: [0, ${lines.length}]`);
        }
        lines.splice(cmd.insert_line, 0, cmd.insert_text.replace(/\n$/, ''));
        await atomicWrite(abs, lines.join('\n'));
        await syncIndex(abs);
        return `The file ${cmd.path} has been edited.`;
      }
      case 'delete': {
        const abs = toAbs(cmd.path);
        if (abs === store.dir) throw new Error('Cannot delete the /memories directory itself');
        const st = await fsp.stat(abs).catch(() => null);
        if (!st) throw new Error(`The path ${cmd.path} does not exist`);
        await fsp.rm(abs, { recursive: true, force: false });
        const rel = toPosix(path.relative(store.dir, abs));
        if (!rel.includes('/')) await store.removeIndexLine(rel);
        return `Successfully deleted ${cmd.path}`;
      }
      case 'rename': {
        const from = toAbs(cmd.old_path);
        const to = toAbs(cmd.new_path);
        if (from === store.dir || to === store.dir) throw new Error('Cannot rename the /memories directory itself');
        if (fs.existsSync(to)) throw new Error(`The destination ${cmd.new_path} already exists`);
        if (!fs.existsSync(from)) throw new Error(`The path ${cmd.old_path} does not exist`);
        await fsp.mkdir(path.dirname(to), { recursive: true, mode: DIR_MODE });
        await fsp.rename(from, to);
        const relFrom = toPosix(path.relative(store.dir, from));
        if (!relFrom.includes('/')) await store.removeIndexLine(relFrom);
        await syncIndex(to);
        return `Successfully renamed ${cmd.old_path} to ${cmd.new_path}`;
      }
    }
    throw new Error(`Unknown memory command: ${(cmd as { command: string }).command}`);
  }

  /** Harness Tool exposing the same command schema (works with any provider). */
  function tool(toolOpts: { name?: string; readOnly?: boolean } = {}): Tool {
    const readOnly = !!toolOpts.readOnly;
    const commands = readOnly ? (['view'] as const) : (['view', 'create', 'str_replace', 'insert', 'delete', 'rename'] as const);
    return defineTool<AnthropicMemoryCommand & Record<string, unknown>>({
      name: toolOpts.name ?? 'memory',
      description:
        readOnly
          ? 'Read-only client-side memory directory at /memories that persists across conversations. Commands: view (path, optional view_range [start, end]).'
          : 'Client-side memory directory at /memories that persists across conversations and context resets. Commands: view (path, optional view_range [start, end]), create (path, file_text), str_replace (path, old_str, new_str), insert (path, insert_line, insert_text), delete (path), rename (old_path, new_path). ASSUME INTERRUPTION: your context window might be reset at any moment, so record progress and learnings as you go. ' +
            MEMORY_WRITE_POLICY,
      inputSchema: s.object({
        command: s.enum(commands),
        path: s.optional(s.string('Path starting with /memories')),
        view_range: s.optional(s.array(s.integer(), 'Optional [start_line, end_line]; -1 end means end of file', { minItems: 2, maxItems: 2 })),
        file_text: s.optional(s.string('Content for create')),
        old_str: s.optional(s.string('Exact unique text to replace')),
        new_str: s.optional(s.string('Replacement text')),
        insert_line: s.optional(s.integer('Line number after which to insert (0 = top of file)', { minimum: 0 })),
        insert_text: s.optional(s.string('Text to insert')),
        old_path: s.optional(s.string('Current path (rename)')),
        new_path: s.optional(s.string('New path (rename)')),
      }),
      annotations: { readOnly, parallelSafe: readOnly, effect: readOnly ? 'none' : 'at-least-once' },
      async execute(input) {
        if (readOnly && input.command !== 'view') return fail(`Memory is read-only: ${input.command} is not allowed`);
        const required: Record<string, string[]> = { view: ['path'], create: ['path', 'file_text'], str_replace: ['path', 'old_str', 'new_str'], insert: ['path', 'insert_line', 'insert_text'], delete: ['path'], rename: ['old_path', 'new_path'] };
        const missing = (required[input.command] ?? []).filter((k) => input[k] === undefined);
        if (missing.length) return fail(`${input.command} requires: ${missing.join(', ')}`);
        try {
          const out = await execute(input as AnthropicMemoryCommand);
          return ok(out, input.command === 'view' ? undefined : { memoryWrite: input.command });
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    });
  }

  return { store, execute, tool };
}

