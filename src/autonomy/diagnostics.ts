/**
 * Edit diagnostics: after a tool changes a file, run a cheap checker for its language and append
 * what it finds to that tool's result (Aider's lint-after-edit). The model sees "line 214:
 * undefined name 'features'" right after the edit instead of declaring success on broken code,
 * and nobody has to write a --verify command.
 *
 * Python: ruff, else pyflakes, else a stdlib fallback (syntax + undefined names via symtable).
 * JavaScript: node --check. Shell: bash -n. JSON: parsed in-process. Checkers run in the session's
 * environment, so they see the same files and sandbox as the agent.
 */
import type { Environment, HarnessPlugin, SessionHandle, ToolResult } from '../core/types.ts';

export interface EditDiagnosticsOptions {
  /** Max characters of diagnostics appended per file. Default 1500. */
  maxChars?: number;
  /** Per-check timeout. Default 20s. */
  timeoutMs?: number;
  /** Refuse to finish while a changed file still has problems, at most this many times. Default 2; 0 disables. */
  maxStopBlocks?: number;
  /** Extra checkers by file extension (".rb": "ruby -c {file}"), overriding the built-ins. */
  commands?: Record<string, string>;
}

// Syntax errors, then names that resolve to nothing: implicit globals that the module never binds
// and that aren't builtins. Catches the NameErrors small models write; no third-party packages.
const PY_FALLBACK = String.raw`
import ast, builtins, symtable, sys
path = sys.argv[1]
src = open(path, encoding='utf-8', errors='replace').read()
try:
    tree = ast.parse(src, path)
except SyntaxError as e:
    print(f"{path}:{e.lineno}:{e.offset or 0}: syntax error: {e.msg}"); sys.exit(1)
top = symtable.symtable(src, path, 'exec')
tables = []
def collect(t):
    tables.append(t)
    for c in t.get_children():
        collect(c)
collect(top)
bound = {s.get_name() for s in top.get_symbols() if s.is_assigned() or s.is_imported() or s.is_namespace()}
bound |= {s.get_name() for t in tables for s in t.get_symbols() if s.is_declared_global() and s.is_assigned()}
star = any(isinstance(n, ast.ImportFrom) and any(a.name == '*' for a in n.names) for n in ast.walk(tree))
# names created at run time (globals().update, exec...) can't be checked statically
star = star or any(k in src for k in ('globals()', 'vars()', 'exec(', '_convert_('))
skip = {'WindowsError', '__file__', '__name__', '__doc__', '__builtins__', '__spec__', '__loader__', '__package__', '__annotations__'}
# (is_local guards a symtable quirk: a function named 'top' looks like module scope)
# scope node by (kind, line): report the use inside the scope where the name is undefined
nodes = {}
for n in ast.walk(tree):
    if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
        nodes.setdefault(n.lineno, []).append(n)
found = []
for t in ([] if star else tables):
    for s in t.get_symbols():
        n = s.get_name()
        if s.is_referenced() and (s.is_global() or t is top) and not s.is_assigned() and not s.is_parameter() and (t is top or not s.is_local()) and n not in bound and n not in skip and not hasattr(builtins, n):
            scopes = [tree] if t is top else nodes.get(t.get_lineno(), [tree])
            line = min((x.lineno, x.col_offset) for sc in scopes for x in ast.walk(sc) if isinstance(x, ast.Name) and x.id == n and isinstance(x.ctx, ast.Load)) if any(isinstance(x, ast.Name) and x.id == n for sc in scopes for x in ast.walk(sc)) else (t.get_lineno(), 0)
            found.append((line, n))
seen = set()
for (ln, col), n in sorted(found):
    if (ln, n) not in seen:
        seen.add((ln, n))
        print(f"{path}:{ln}:{col + 1}: undefined name '{n}'")
sys.exit(1 if seen else 0)
`;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

async function pythonChecker(env: Environment): Promise<(file: string) => string> {
  if ((await env.exec('command -v ruff', { timeoutMs: 5000 })).exitCode === 0) return (f) => `ruff check --quiet --output-format concise --select F,E9 ${q(f)}`;
  if ((await env.exec('python3 -c "import pyflakes"', { timeoutMs: 5000 })).exitCode === 0) return (f) => `python3 -m pyflakes ${q(f)}`;
  return (f) => `python3 - ${q(f)} <<'HARNESS_PY_CHECK'\n${PY_FALLBACK}\nHARNESS_PY_CHECK`;
}

export function editDiagnostics(opts: EditDiagnosticsOptions = {}): HarnessPlugin {
  const maxChars = opts.maxChars ?? 1500;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const py = new WeakMap<SessionHandle, Promise<(file: string) => string>>();
  // per session: latest problems of each changed file (cleared when a later change checks clean), stop refusals so far
  const open = new WeakMap<SessionHandle, { files: Map<string, string>; blocks: number }>();
  const stateOf = (s: SessionHandle) => open.get(s) ?? (open.set(s, { files: new Map(), blocks: 0 }), open.get(s)!);

  async function check(session: SessionHandle, file: string): Promise<string | null> {
    const env = session.config.env;
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
    if (ext === '.json') {
      try {
        JSON.parse(await env.readFile(file));
        return null;
      } catch (e) {
        return `${file}: invalid JSON: ${(e as Error).message}`;
      }
    }
    let cmd = opts.commands?.[ext]?.replaceAll('{file}', q(file));
    if (!cmd && ext === '.py') {
      if (!py.has(session)) py.set(session, pythonChecker(env));
      cmd = (await py.get(session)!)(file);
    }
    if (!cmd && ['.js', '.mjs', '.cjs'].includes(ext)) cmd = `node --check ${q(file)}`;
    if (!cmd && ['.sh', '.bash'].includes(ext)) cmd = `bash -n ${q(file)}`;
    if (!cmd) return null;
    const r = await env.exec(cmd, { timeoutMs });
    if (r.exitCode === 0 || r.exitCode === 127) return null; // clean, or checker not installed
    const out = `${r.stdout}\n${r.stderr}`.trim();
    return out ? (out.length > maxChars ? out.slice(0, maxChars) + '\n…' : out) : null;
  }

  return {
    name: 'edit-diagnostics',
    hooks: [
      {
        event: 'tool.result',
        name: 'edit-diagnostics',
        priority: 200,
        handler: async ({ payload, session }) => {
          const files = (payload.result.meta?.filesChanged as string[] | undefined) ?? [];
          if (payload.result.isError || !files.length) return;
          const found: string[] = [];
          const st = stateOf(session);
          for (const f of files) {
            const d = await check(session, f).catch(() => null);
            if (d) {
              found.push(d);
              st.files.set(f, d);
            } else st.files.delete(f);
          }
          if (!found.length) return;
          const text = `\n\nThe file now has problems (automatic check after the edit):\n${found.join('\n')}\nFix them before moving on.`;
          const c = payload.result.content;
          const updated: ToolResult = { ...payload.result, content: typeof c === 'string' ? c + text : [...c, { type: 'text', text }], meta: { ...payload.result.meta, diagnostics: found } };
          return { updatedResult: updated };
        },
      },
      {
        event: 'prompt.submit',
        name: 'edit-diagnostics:reset',
        handler: ({ session }) => void (stateOf(session).blocks = 0),
      },
      {
        event: 'stop',
        name: 'edit-diagnostics:stop',
        priority: 80,
        handler: ({ session }) => {
          const st = stateOf(session);
          if (!st.files.size || st.blocks >= (opts.maxStopBlocks ?? 2)) return;
          st.blocks++;
          return { decision: 'block', reason: `These files you changed still have problems:\n${[...st.files.values()].join('\n')}\nFix them before finishing (an edit, or rewrite a file you created), or explain why they can't be fixed.` };
        },
      },
    ],
  };
}
