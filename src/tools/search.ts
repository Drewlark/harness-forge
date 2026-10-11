/**
 * Agentic search tools (grep / glob). Agentic search over the live tree
 * generally beats vector RAG for code: always fresh, exact, cheap to set up.
 * Uses ripgrep through the environment when available, with a portable
 * fallback that walks the environment's filesystem API (works in memory/remote envs).
 */
import { s } from '../core/schema.ts';
import type { Environment, Tool } from '../core/types.ts';
import { truncateMiddle } from '../core/util.ts';
import { defineTool, fail, ok } from './define.ts';

const DEFAULT_IGNORES = ['.git', 'node_modules', '.harness', 'dist', 'build', '.venv', '__pycache__', '.next', 'target'];

/** Regex source for the class opening at `g[i] === '['` and the index of its `]`, or null (then `[` is literal). A `]` right after `[` / `[!` is a member. */
function globClass(g: string, i: number): { src: string; end: number } | null {
  let j = i + 1;
  if (g[j] === '!' || g[j] === '^') j++;
  if (g[j] === ']') j++;
  const end = g.indexOf(']', j);
  if (end < 0) return null;
  let body = g.slice(i + 1, end).replace(/\\/g, '\\\\');
  if (body.startsWith('!')) body = '^' + body.slice(1);
  const src = `[${body}]`;
  try {
    new RegExp(src); // e.g. `[z-a]` is not a valid range
  } catch {
    return null;
  }
  return { src, end };
}

/** Index of the `}` closing the brace group that opens at `g[i] === '{'`, or -1 (then `{` is literal). */
function braceEnd(g: string, i: number): number {
  let depth = 0;
  for (let j = i; j < g.length; j++) {
    const c = g[j];
    if (c === '[') j = globClass(g, j)?.end ?? j;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j;
  }
  return -1;
}

/**
 * Translate a glob into a RegExp that must match the whole string (no implicit
 * anchoring rules; see integrations/util.ts for the gitignore-style variant).
 * `*` and `?` stay within a path segment; `**` spans segments when it is a whole
 * segment (`**`/`a/**`/`**`/`), elsewhere it acts like `*`. `[abc]`, `[!abc]` and
 * nested `{a,b}` alternatives (whose items are globs too) are supported. Unclosed
 * `[` / `{` and stray `}` are literal characters, so any input yields a valid RegExp.
 */
export function globToRegExp(glob: string): RegExp {
  const g = glob;
  let re = '';
  let braces = 0;
  // Segment boundaries for `**`: path separators, and brace/alternative edges inside a group.
  const startsSegment = (i: number) => i === 0 || g[i - 1] === '/' || (braces > 0 && (g[i - 1] === '{' || g[i - 1] === ','));
  const endsSegment = (i: number) => i === g.length || g[i] === '/' || (braces > 0 && (g[i] === '}' || g[i] === ','));
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    switch (c) {
      case '*':
        if (g[i + 1] === '*' && startsSegment(i) && endsSegment(i + 2)) {
          if (g[i + 2] === '/') {
            re += '(?:.*/)?';
            i += 2;
          } else {
            re += '.*';
            i++;
          }
        } else {
          re += '[^/]*';
          while (g[i + 1] === '*') i++;
        }
        break;
      case '?':
        re += '[^/]';
        break;
      case '[': {
        const cls = globClass(g, i);
        if (cls) {
          re += cls.src;
          i = cls.end;
        } else re += '\\[';
        break;
      }
      case '{':
        if (braceEnd(g, i) < 0) re += '\\{';
        else {
          braces++;
          re += '(?:';
        }
        break;
      case '}':
        if (braces) {
          braces--;
          re += ')';
        } else re += '\\}';
        break;
      case ',':
        re += braces ? '|' : ',';
        break;
      default:
        re += /[.+^$()|[\]\\]/.test(c) ? `\\${c}` : c;
    }
  }
  return new RegExp('^' + re + '$');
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
        const r = await ctx.env.exec(`rg --files --hidden ${DEFAULT_IGNORES.map((d) => `-g '!${d}'`).join(' ')} -g ${shq(pattern)} . | head -n ${max * 4}`, { cwd: root, timeoutMs: 60_000 });
        files = r.stdout.split('\n').filter(Boolean).map((f) => f.replace(/^\.\//, ''));
      } else {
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
        const r = await ctx.env.exec(`rg ${flags.join(' ')} -e ${shq(pattern)} ${shq(target)} | head -n ${max + 1}`, { timeoutMs: 60_000 });
        if (r.exitCode !== 0 && !r.stdout && r.stderr && !/broken pipe/i.test(r.stderr)) return fail(`grep error: ${r.stderr.trim()}`);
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
