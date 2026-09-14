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

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
        i += glob[i + 2] === '/' ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      re += '(?:' + glob.slice(i + 1, end).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')';
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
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
