/**
 * Agentic search tools (grep / glob). Agentic search over the live tree
 * generally beats vector RAG for code: always fresh, exact, cheap to set up.
 * Uses ripgrep through the environment when available, with a portable
 * fallback that walks the environment's filesystem API (works in memory/remote envs).
 */
import { s } from '../core/schema.ts';
import type { Environment, ExecOptions, Tool } from '../core/types.ts';
import { truncateMiddle } from '../core/util.ts';
import { defineTool, fail, ok } from './define.ts';

const DEFAULT_IGNORES = ['.git', 'node_modules', '.harness', 'dist', 'build', '.venv', '__pycache__', '.next', 'target'];

export function globToRegExp(glob: string): RegExp {
  return new RegExp('^' + globSource(glob) + '$');
}

/**
 * Glob (or one `{}` alternative of it) to RegExp source. Alternatives may nest and contain
 * wildcards. An unterminated `{` and a stray `}` are literal characters: patterns come from
 * models and settings files, and a malformed one must neither hang nor throw.
 */
function globSource(glob: string): string {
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

/** Index of the `}` matching the `{` at `open` (nesting aware), or -1. */
function closingBrace(glob: string, open: number): number {
  let depth = 0;
  for (let i = open; i < glob.length; i++) {
    if (glob[i] === '{') depth++;
    else if (glob[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Split an alternation body on its top-level commas. */
function splitAlternatives(body: string): string[] {
  const parts: string[] = [];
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

async function walk(env: Environment, root: string, out: string[], limit: number, rel = ''): Promise<void> {
  if (out.length >= limit) return;
  let entries;
  try {
    entries = await env.listDir(root + (rel ? '/' + rel : ''));
  } catch {
    return;
  }
  for (const e of entries) {
    if (DEFAULT_IGNORES.includes(e.name)) continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDir) await walk(env, root, out, limit, p);
    else out.push(p);
    if (out.length >= limit) return;
  }
}

let rgAvailable: Map<string, boolean> = new Map();
async function hasRg(env: Environment): Promise<boolean> {
  if (env.kind === 'memory') return false;
  if (!rgAvailable.has(env.id)) {
    const r = await env.exec('command -v rg', { timeoutMs: 5000 }).catch(() => null);
    rgAvailable.set(env.id, !!r && r.exitCode === 0);
  }
  return rgAvailable.get(env.id)!;
}

function shq(x: string): string {
  return `'${x.replace(/'/g, `'\\''`)}'`;
}

const RG_STATUS = '__hforge_rg_status=';

/**
 * Run ripgrep through `head` (so a huge result stops it early) without losing ripgrep's own exit
 * status: a pipeline reports head's, which made every rg failure (bad regex, bad glob, missing
 * path) look like an empty result. rg exits 0 = matches, 1 = none, >= 2 = error; 141 (SIGPIPE)
 * only means head stopped reading. Returns the output, or an error message for the model.
 */
async function execRg(env: Environment, command: string, headLines: number, opts: ExecOptions): Promise<{ stdout: string; error?: string }> {
  const r = await env.exec(`{ ${command}; echo "${RG_STATUS}$?" >&2; } | head -n ${headLines}`, opts);
  const m = new RegExp(`${RG_STATUS}(\\d+)`).exec(r.stderr);
  const status = m ? Number(m[1]) : r.exitCode;
  const stderr = r.stderr.replace(new RegExp(`${RG_STATUS}\\d+`), '').trim();
  if (status >= 2 && status !== 141 && !/broken pipe/i.test(stderr)) return { stdout: r.stdout, error: `ripgrep failed (exit ${status}): ${stderr || 'no error output'}` };
  return { stdout: r.stdout };
}

export function globTool(): Tool {
  return defineTool<{ pattern: string; path?: string; limit?: number }>({
    name: 'glob',
    description: 'Find files by glob pattern (e.g. "src/**/*.ts", "**/*.{md,mdx}"). Returns paths relative to the search root, sorted. Ignores .git, node_modules and build output.',
    inputSchema: s.object({
      pattern: s.string('Glob pattern'),
      path: s.optional(s.string('Directory to search (default: workspace root)')),
      limit: s.optional(s.integer('Max results (default 500)', { minimum: 1 })),
    }),
    annotations: { readOnly: true },
    async execute({ pattern, path, limit }, ctx) {
      const root = ctx.env.resolve(path ?? '.');
      const max = limit ?? 500;
      let files: string[] = [];
      if (await hasRg(ctx.env)) {
        const r = await execRg(ctx.env, `rg --files --hidden ${DEFAULT_IGNORES.map((d) => `-g '!${d}'`).join(' ')} -g ${shq(pattern)} .`, max * 4, { cwd: root, timeoutMs: 60_000 });
        if (r.error) return fail(`glob error: ${r.error}`);
        files = r.stdout.split('\n').filter(Boolean).map((f) => f.replace(/^\.\//, ''));
      } else {
        const st = await ctx.env.stat(root);
        // (An empty in-memory workspace root has no stat entry but is still a directory.)
        if (st ? !st.isDir : root !== ctx.env.resolve('.')) return fail(`glob: no such directory: ${path ?? '.'}`);
        const all: string[] = [];
        await walk(ctx.env, root, all, 50_000);
        const re = globToRegExp(pattern);
        const reBase = pattern.includes('/') ? null : globToRegExp(pattern);
        files = all.filter((f) => re.test(f) || (reBase && reBase.test(f.split('/').pop()!)));
      }
      files.sort();
      const shown = files.slice(0, max);
      if (!shown.length) return ok(`No files match ${pattern}`);
      return ok(shown.join('\n') + (files.length > max ? `\n[${files.length - max} more; refine the pattern]` : ''));
    },
  });
}

export function grepTool(): Tool {
  return defineTool<{ pattern: string; path?: string; glob?: string; ignore_case?: boolean; context?: number; files_only?: boolean; limit?: number }>({
    name: 'grep',
    description:
      'Search file contents with a regular expression (ripgrep syntax). Returns "path:line:text" matches, or only file paths with files_only. Use glob to restrict file types.',
    inputSchema: s.object({
      pattern: s.string('Regular expression'),
      path: s.optional(s.string('File or directory to search (default: workspace root)')),
      glob: s.optional(s.string('Only search files matching this glob, e.g. "*.py"')),
      ignore_case: s.optional(s.boolean()),
      context: s.optional(s.integer('Lines of context around each match', { minimum: 0, maximum: 20 })),
      files_only: s.optional(s.boolean('Return only matching file paths')),
      limit: s.optional(s.integer('Max output lines (default 400)', { minimum: 1 })),
    }),
    annotations: { readOnly: true },
    async execute({ pattern, path, glob, ignore_case, context, files_only, limit }, ctx) {
      const max = limit ?? 400;
      const target = path ?? '.';
      if (await hasRg(ctx.env)) {
        const flags = ['--line-number', '--no-heading', '--color=never', '--hidden', ...DEFAULT_IGNORES.map((d) => `-g '!${d}'`)];
        if (ignore_case) flags.push('-i');
        if (context) flags.push(`-C ${context}`);
        if (files_only) flags.push('-l');
        if (glob) flags.push(`-g ${shq(glob)}`);
        const r = await execRg(ctx.env, `rg ${flags.join(' ')} -e ${shq(pattern)} ${shq(target)}`, max + 1, { timeoutMs: 60_000 });
        if (r.error) return fail(`grep error: ${r.error}`);
        const lines = r.stdout.split('\n').filter(Boolean);
        if (!lines.length) return ok(`No matches for /${pattern}/`);
        return ok(truncateMiddle(lines.slice(0, max).join('\n'), 40_000).text + (lines.length > max ? `\n[more matches; narrow the search]` : ''));
      }
      let re: RegExp;
      try {
        re = new RegExp(pattern, ignore_case ? 'i' : '');
      } catch (e) {
        return fail(`invalid regex: ${(e as Error).message}`);
      }
      const root = ctx.env.resolve(target);
      const st = await ctx.env.stat(root);
      if (!st && root !== ctx.env.resolve('.')) return fail(`grep: no such file or directory: ${target}`);
      const files: string[] = [];
      if (st && !st.isDir) files.push('');
      else await walk(ctx.env, root, files, 20_000);
      const gre = glob ? globToRegExp(glob.includes('/') ? glob : `**/${glob}`) : null;
      const out: string[] = [];
      for (const f of files) {
        if (gre && f && !gre.test(f) && !globToRegExp(glob!).test(f.split('/').pop()!)) continue;
        const abs = f ? `${root}/${f}` : root;
        let text: string;
        try {
          text = await ctx.env.readFile(abs);
        } catch {
          continue;
        }
        const lines = text.split('\n');
        let matched = false;
        for (let i = 0; i < lines.length; i++) {
          if (!re.test(lines[i])) continue;
          matched = true;
          if (files_only) break;
          const c = context ?? 0;
          for (let j = Math.max(0, i - c); j <= Math.min(lines.length - 1, i + c); j++) out.push(`${f || target}:${j + 1}:${lines[j]}`);
          if (out.length > max) break;
        }
        if (files_only && matched) out.push(f || target);
        if (out.length > max) break;
      }
      if (!out.length) return ok(`No matches for /${pattern}/`);
      return ok(out.slice(0, max).join('\n') + (out.length > max ? '\n[more matches; narrow the search]' : ''));
    },
  });
}

export function searchTools(): Tool[] {
  return [globTool(), grepTool()];
}
