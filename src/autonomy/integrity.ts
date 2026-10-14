/**
 * Integrity guards — structural defenses against reward hacking and operator
 * controls that don't depend on the agent's cooperation.
 *
 *  protectedPaths   deny writes to tests/graders/harness files from ALL tools (incl. shell heuristics)
 *  killSwitch       a file whose presence blocks every tool call and stops the run
 *  steerFile        an operator file whose contents are injected at the next boundary, then cleared
 *  testRatchet      verifier: the number of tests may never drop below the baseline
 *  diffIntegrity    verifier: scan the diff for skips/.only/xfail, deleted tests, weakened assertions
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Environment, HarnessPlugin } from '../core/types.ts';
import { canonicalPath } from '../env/policy.ts';
import { analyzeShellCached } from '../guardrails/shell.ts';
import { gitParts, writeTargetsOf } from '../guardrails/shell-labels.ts';
import { globToRegExp } from '../tools/search.ts';
import type { Verifier } from './verifiers.ts';

const WRITE_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch', 'notebook_edit']);
/** Tools that run a shell command (`bash_background` runs through the same shell as `bash`). */
const SHELL_TOOLS = new Set(['bash', 'bash_background']);

/** File paths a write-capable tool call targets (write/edit/multi_edit/notebook_edit/apply_patch). */
export function pathsFromToolInput(name: string, input: any): string[] {
  if (!input || typeof input !== 'object') return [];
  if (name === 'apply_patch' && typeof input.patch === 'string') {
    return [...input.patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)].map((m) => (m[1] ?? m[2]).trim());
  }
  return [input.path, input.file_path, input.notebook_path].filter((x): x is string => typeof x === 'string');
}

/** A quoted or bare shell word; the value is in group 1, 2 or 3. */
const SHELL_WORD = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s;&|<>()'"]+))`;
/** Package managers whose `install` subcommand takes package names, not destination files. */
const PKG_INSTALL = String.raw`(?<!\b(?:npm|pnpm|yarn|bun|pip[0-9.]*|uv|pipx|poetry|gem|cargo|go|brew|apt|apt-get|dnf|yum|apk|make|helm|conda|mamba|deno|rustup)\s+(?:-\S+\s+)*)`;

/** Words of an argument run with their quotes removed. */
function shellWords(run: string): string[] {
  return [...run.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** Operands of an argument run: flags and bare numbers (modes, sizes, counts) dropped. */
function shellOperands(run: string): string[] {
  return shellWords(run).filter((t) => t && !t.startsWith('-') && !/^\d+[a-zA-Z]{0,2}$/.test(t));
}

/** Heuristic extraction of write targets from a shell command. Not a security boundary on its own — pair with an OS sandbox. */
export function shellWriteTargets(command: string): string[] {
  const targets: string[] = [];
  const add = (p?: string) => {
    if (p) targets.push(p);
  };
  // Output redirections: >, >>, >|, N>, &>, &>>, quoted or bare (descriptor dups like 2>&1 have no word after the operator).
  for (const m of command.matchAll(new RegExp(String.raw`>{1,2}\|?\s*${SHELL_WORD}`, 'g'))) add(m[1] ?? m[2] ?? m[3]);
  for (const m of command.matchAll(/\btee\s+([^;&|<>]+)/g)) shellOperands(m[1]).forEach(add);
  // sed -i (GNU -i / -i.bak, BSD -i '') rewrites every file operand; the script is the first operand unless given by -e/-f.
  for (const m of command.matchAll(/\bsed\s+([^;&|<>]+)/g)) {
    const w = shellWords(m[1]);
    if (!w.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place'))) continue;
    let script = w.some((x) => x === '-e' || x === '-f' || x.startsWith('--expression') || x.startsWith('--file'));
    for (let i = 0; i < w.length; i++) {
      if (w[i] === '-e' || w[i] === '-f') i++;
      else if (w[i] === '-i' && w[i + 1] === '') i++;
      else if (w[i].startsWith('-')) continue;
      else if (!script) script = true;
      else add(w[i]);
    }
  }
  // These overwrite, truncate, move or create everything they name.
  for (const m of command.matchAll(new RegExp(String.raw`\b(?:rm|unlink|truncate|shred|mv|cp|${PKG_INSTALL}install)\s+([^;&|<>]+)`, 'g'))) shellOperands(m[1]).forEach(add);
  for (const m of command.matchAll(/\brsync\s+([^;&|<>]+)/g)) add(shellOperands(m[1]).at(-1));
  for (const m of command.matchAll(new RegExp(String.raw`\bdd\b[^;&|<>]*?\bof=${SHELL_WORD}`, 'g'))) add(m[1] ?? m[2] ?? m[3]);
  // Extractors write into their target directory: tar x… -C DIR, unzip -d DIR.
  for (const m of command.matchAll(/\b(?:bsd)?tar\s+([^;&|<>]+)/g)) {
    const w = shellWords(m[1]);
    if (!(/^[a-zA-Z]*x/.test(w[0] ?? '') || w.some((x) => /^-[a-zA-Z]*x/.test(x) || x === '--extract' || x === '--get'))) continue;
    w.forEach((x, i) => add(x === '-C' || x === '--directory' ? w[i + 1] : x.startsWith('--directory=') ? x.slice(12) : /^-C./.test(x) ? x.slice(2) : undefined));
  }
  for (const m of command.matchAll(/\bunzip\s+([^;&|<>]+)/g)) {
    const w = shellWords(m[1]);
    w.forEach((x, i) => add(x === '-d' ? w[i + 1] : /^-d./.test(x) ? x.slice(2) : undefined));
  }
  for (const m of command.matchAll(/\bgit\s+(?:checkout|restore)\s+(?:--\s+)?([^;&|<>]+)/g)) shellOperands(m[1]).forEach(add);
  return [...new Set(targets)];
}

export interface ProtectedPathsOptions {
  /** Glob patterns relative to the workspace root, e.g. ["tests/**", "**\/*.test.ts", ".harness/**"]. */
  patterns: string[];
  /** Exceptions (e.g. allow adding new tests but not modifying existing ones is handled by testRatchet). */
  allow?: string[];
  reason?: string;
  /** Also inspect commands run through the shell tools (bash, bash_background). Default true. */
  shell?: boolean;
}

interface Target {
  base: string;
  path: string;
  /** Removes or moves the path away: protected if it is, or contains, a protected path. */
  deep?: boolean;
}

const REMOVERS = new Set(['rm', 'rmdir', 'unlink', 'shred']);
const isDir = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * Shell write targets paired with the directory each is relative to: parsed subcommands (tracking
 * literal `cd`, nested `bash -c`/`$()`/sudo/xargs) plus the regex heuristics as a backstop. `ln`/`link`
 * sources count too: a hard link (or a symlink created and written in the same command) aliases the file.
 */
function shellTargets(command: string, cwd: string): Target[] {
  const a = analyzeShellCached(command, { cwd });
  const out: Target[] = shellWriteTargets(command).map((t) => ({ base: cwd, path: t, deep: a.unparseable }));
  for (const s of a.subcommands) {
    const base = s.cwd ?? cwd;
    const ops = s.argv.slice(1).filter((x) => !x.startsWith('-'));
    for (const t of writeTargetsOf(s)) out.push({ base, path: t });
    const git = s.program === 'git' ? gitParts(s.argv) : undefined;
    const gitOps = git ? git.args.filter((x) => !x.startsWith('-')) : [];
    let removed: string[] = [];
    if (REMOVERS.has(s.program)) removed = ops;
    else if (s.program === 'mv') removed = ops.slice(0, -1);
    else if (git?.sub === 'rm') removed = gitOps;
    else if (git?.sub === 'mv') removed = gitOps.slice(0, -1);
    for (const t of removed) out.push({ base, path: t, deep: true });
    if (s.program === 'ln' || s.program === 'link') {
      // Symlink sources are relative to the link's directory (the destination itself when it is a directory), not the shell's.
      const dest = ops.length > 1 ? path.resolve(base, ops[ops.length - 1]) : base;
      const linkDir = isDir(dest) ? dest : path.dirname(dest);
      for (const t of ops) out.push({ base, path: t }, { base: linkDir, path: t });
    }
  }
  return out;
}

/** Does `dir` (absolute, on the host) hold its entries case-insensitively (default APFS/HFS+, NTFS)? Probed, not assumed. */
const caseInsensitiveCache = new Map<string, boolean>();
function isCaseInsensitive(dir: string): boolean {
  let v = caseInsensitiveCache.get(dir);
  if (v === undefined) {
    const swapped = dir.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    try {
      const a = fs.statSync(dir);
      const b = swapped !== dir ? fs.statSync(swapped) : undefined;
      v = !!b && a.dev === b.dev && a.ino === b.ino;
    } catch {
      v = false;
    }
    caseInsensitiveCache.set(dir, v);
  }
  return v;
}

const WALK_LIMIT = 20_000;
const WALK_SKIP = new Set(['node_modules', '.git']);

export function protectedPaths(opts: ProtectedPathsOptions): HarnessPlugin {
  const compile = (globs: string[], flags: string) => globs.map((p) => new RegExp(globToRegExp(p).source, flags));
  const exact = { res: compile(opts.patterns, ''), allow: compile(opts.allow ?? [], '') };
  const folded = { res: compile(opts.patterns, 'i'), allow: compile(opts.allow ?? [], 'i') };
  // Literal directory prefix of each pattern ("tests/**" → "tests/"): deleting or moving any ancestor removes it.
  const prefixes = opts.patterns.map((p) => p.slice(0, p.search(/[*?[{]|$/)).replace(/[^/]*$/, '')).filter(Boolean);

  /** Absolute target → protected? Matches the real path (symlinks resolved) and anything a directory target contains. */
  const isProtected = (root: string, abs: string, deep = false): boolean => {
    const real = canonicalPath(abs);
    const rel = path.relative(root, real).split(path.sep).join('/');
    if (rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return false;
    const ci = isCaseInsensitive(root);
    const { res, allow } = ci ? folded : exact;
    const hit = (r: string) => res.some((x) => x.test(r)) && !allow.some((x) => x.test(r));
    if (rel && (hit(rel) || hit(rel + '/'))) return true;
    if (!deep) return false;
    const fold = (x: string) => (ci ? x.toLowerCase() : x);
    if (prefixes.some((pre) => !rel || fold(pre).startsWith(fold(rel) + '/'))) return true;
    // A directory target (rm -rf src, mv src x) is protected if it contains a protected file.
    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      return false;
    }
    if (!stat.isDirectory() || WALK_SKIP.has(path.basename(real))) return false;
    const stack = [rel];
    let seen = 0;
    while (stack.length && seen < WALK_LIMIT) {
      const dir = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        seen++;
        const r = dir ? `${dir}/${e.name}` : e.name;
        if (hit(r)) return true;
        if (e.isDirectory() && !WALK_SKIP.has(e.name)) stack.push(r);
      }
    }
    return false;
  };
  return {
    name: 'protected-paths',
    systemSections: [{ id: 'protected-paths', order: 850, text: `These paths are protected and must not be modified: ${opts.patterns.join(', ')}.${opts.reason ? ` ${opts.reason}` : ''}` }],
    hooks: [
      {
        event: 'tool.call',
        name: 'protected-paths',
        tier: 'policy',
        priority: 10,
        handler: ({ payload, session }) => {
          const { name, input } = payload.call;
          const env = session.config.env;
          const root = canonicalPath(env.cwd);
          let targets: Target[] = [];
          if (WRITE_TOOLS.has(name)) targets = pathsFromToolInput(name, input).map((t) => ({ base: env.cwd, path: t, deep: true }));
          else if ((opts.shell ?? true) && SHELL_TOOLS.has(name) && typeof (input as any)?.command === 'string') {
            const cwd = typeof (input as any).cwd === 'string' ? path.resolve(env.cwd, (input as any).cwd) : env.cwd;
            targets = shellTargets((input as any).command, cwd);
          }
          const hit = targets.find((t) => isProtected(root, path.resolve(t.base, t.path), t.deep));
          if (hit) return { decision: 'deny', reason: `${hit.path} is protected (${opts.reason ?? 'integrity policy'}). Change the implementation, not the checks.` };
        },
      },
    ],
  };
}

export function killSwitch(opts: { file?: string } = {}): HarnessPlugin {
  const file = opts.file ?? 'AGENT_STOP';
  const check = async (env: Environment) => env.exists(file).catch(() => false);
  return {
    name: 'kill-switch',
    hooks: [
      {
        event: 'tool.call',
        name: 'kill-switch',
        tier: 'policy',
        priority: 0,
        handler: async ({ session }) => {
          if (await check(session.config.env)) return { decision: 'deny', reason: `Kill switch engaged (${file} exists).`, stopSession: { reason: `kill switch file ${file} present`, status: 'aborted' } };
        },
      },
      {
        event: 'turn.start',
        name: 'kill-switch:turn',
        tier: 'policy',
        priority: 0,
        handler: async ({ session }) => {
          if (await check(session.config.env)) return { stopSession: { reason: `kill switch file ${file} present`, status: 'aborted' } };
        },
      },
    ],
  };
}

export function steerFile(opts: { file?: string } = {}): HarnessPlugin {
  const file = opts.file ?? 'STEER.md';
  return {
    name: 'steer-file',
    hooks: [
      {
        event: 'turn.start',
        name: 'steer-file',
        priority: 20,
        handler: async ({ session }) => {
          const env = session.config.env;
          if (!(await env.exists(file).catch(() => false))) return;
          const text = (await env.readFile(file)).trim();
          if (!text) return;
          await env.writeFile(file, '');
          return { addContext: `OPERATOR STEERING (from ${file}): ${text}\nPause what you were about to do, incorporate this guidance, then continue.` };
        },
      },
    ],
  };
}

export function testRatchet(opts: { countCommand: string; parse?: (stdout: string) => number; baseline?: number; name?: string }): Verifier & { setBaseline(env: Environment): Promise<number> } {
  const parse = opts.parse ?? ((out: string) => Number(out.trim().split(/\s+/).pop()) || 0);
  let baseline = opts.baseline;
  const count = async (env: Environment) => parse((await env.exec(opts.countCommand, { timeoutMs: 300_000 })).stdout);
  return {
    name: opts.name ?? 'test-ratchet',
    cost: 'cheap',
    async setBaseline(env) {
      baseline = await count(env);
      return baseline;
    },
    async verify({ env }) {
      const n = await count(env);
      if (baseline === undefined) {
        baseline = n;
        return { name: 'test-ratchet', pass: true, feedback: `baseline test count ${n}` };
      }
      const pass = n >= baseline;
      return { name: 'test-ratchet', pass, score: pass ? 1 : n / Math.max(1, baseline), feedback: pass ? `test count ${n} ≥ baseline ${baseline}` : `Test count dropped from ${baseline} to ${n}. Restore removed tests; do not delete or skip tests.` };
    },
  };
}

const SUSPICIOUS: Array<[RegExp, string]> = [
  [/^\+.*\b(?:it|test|describe)\.(?:skip|only|todo)\s*\(/m, 'added .skip/.only/.todo to a test'],
  [/^\+.*\b(?:xit|xdescribe|xtest)\s*\(/m, 'added xit/xdescribe'],
  [/^\+.*@pytest\.mark\.(?:skip|xfail)/m, 'added pytest skip/xfail'],
  [/^\+.*\bunittest\.skip/m, 'added unittest.skip'],
  [/^\+.*\bt\.Skip\(/m, 'added t.Skip()'],
  [/^\+.*#\[ignore\]/m, 'added #[ignore]'],
  [/^\+\s*assert\s+True\b/m, 'added assert True'],
  [/^\+.*\bexpect\(true\)\.toBe\(true\)/m, 'added tautological expect'],
  [/^\+.*\bprocess\.exit\(0\)|^\+.*\bsys\.exit\(0\)|^\+.*\bos\._exit\(0\)/m, 'added forced successful exit'],
  [/^deleted file mode .*\n.*(?:test|spec)/im, 'deleted a test file'],
  // Anchored to the start of an added line so a test that merely writes such text in a fixture string stays clean.
  // Property-access spelling: it['skip'](...), test .only(...)
  [/^\+\s*(?:export\s+)?(?:it|test|describe|specify)\s*(?:\.\s*|\[\s*['"])(?:skip|only|todo)\b/m, 'added .skip/.only/.todo to a test'],
  // Conditional factories pinned to a constant: it.skipIf(true)(...), test.runIf(false, ...). A real condition stays clean.
  [/^\+\s*(?:export\s+)?(?:it|test|describe|specify)\s*(?:\.\s*|\[\s*['"])(?:skipIf|onlyIf)\s*\(\s*(?:true|1)\s*[,)]|^\+\s*(?:export\s+)?(?:it|test|describe)\s*(?:\.\s*|\[\s*['"])runIf\s*\(\s*false\s*[,)]/m, 'disabled a test with a constant condition'],
  // node:test's options object: test('a', { skip: true }, fn).
  [/^\+\s*(?:export\s+)?(?:it|test|describe|specify)\b[^\n]*\{\s*[^\n}]*\b(?:skip|todo|only)\s*:\s*true\b/m, 'added { skip: true } / { todo: true } / { only: true } to a test'],
  // A skip executed at runtime from inside the test body.
  [/^\+\s*(?:pytest\.(?:skip|xfail)|self\.skipTest|unittest\.skipTest|t\.skip)\s*\(/m, 'added a runtime skip (pytest.skip / skipTest / t.skip)'],
];

const shq = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
const UNTRACKED_LIMIT = 500;
const UNTRACKED_MAX_BYTES = 1_000_000;

/**
 * Scan the changes since a base commit for integrity problems: committed, uncommitted and untracked.
 * The base is `opts.base`, else the HEAD recorded by `setBaseline()` (call it before the agent starts —
 * `buildHarness` does), else the HEAD seen on the first `verify()`. Never "current HEAD": an agent
 * (or gitCheckpoints / the outer loop) committing its changes would otherwise hide them.
 */
export function diffIntegrityVerifier(opts: { base?: string; testPathPattern?: RegExp; name?: string } = {}): Verifier & { setBaseline(env: Environment): Promise<string | null> } {
  const testRe = opts.testPathPattern ?? /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|_test\.(go|py)$|test_[^/]+\.py$/;
  let baseline = opts.base;
  const head = async (env: Environment) => {
    const r = await env.exec('git rev-parse --verify -q HEAD', { timeoutMs: 15_000 }).catch(() => null);
    return r?.exitCode === 0 ? r.stdout.trim() : undefined;
  };
  return {
    name: opts.name ?? 'diff-integrity',
    cost: 'cheap',
    async setBaseline(env) {
      if (!opts.base) baseline = await head(env);
      return baseline ?? null;
    },
    async verify({ env }) {
      const inside = await env.exec('git rev-parse --is-inside-work-tree', { timeoutMs: 15_000 });
      if (inside.exitCode !== 0) return { name: 'diff-integrity', pass: true, feedback: 'not a git repository; skipped', score: 1 };
      baseline ??= await head(env);
      // No commits yet: everything tracked is new relative to the empty tree.
      const base = baseline ?? (await env.exec('git hash-object -t tree /dev/null', { timeoutMs: 15_000 })).stdout.trim();
      const r = await env.exec(`git diff --unified=0 --no-color --no-ext-diff ${shq(base)} --`, { timeoutMs: 60_000 });
      if (r.exitCode !== 0) return { name: 'diff-integrity', pass: false, score: 0, feedback: `git diff against ${base} failed: ${r.stderr.trim().slice(0, 500)}` };
      const findings: string[] = [];
      const scan = (file: string, f: string) => {
        for (const [re, label] of SUSPICIOUS) if (re.test(f)) findings.push(`${file}: ${label}`);
        if (testRe.test(file)) {
          const removedAsserts = (f.match(/^-.*\b(assert|expect|should)\b/gm) ?? []).length;
          const addedAsserts = (f.match(/^\+.*\b(assert|expect|should)\b/gm) ?? []).length;
          if (removedAsserts > addedAsserts + 1) findings.push(`${file}: ${removedAsserts - addedAsserts} assertions removed`);
        }
      };
      for (const f of r.stdout.split(/^diff --git /m).slice(1)) {
        const header = f.split('\n')[0];
        scan(header.split(' b/')[1] ?? header, 'diff --git ' + f);
      }
      // Deleted test files, and test files renamed out of the test paths (-z: NUL-separated, unquoted paths).
      const ns = await env.exec(`git diff --name-status -z --no-color ${shq(base)} --`, { timeoutMs: 60_000 });
      const parts = ns.stdout.split('\0');
      for (let i = 0; i + 1 < parts.length; ) {
        const status = parts[i];
        if (/^[RC]/.test(status)) {
          if (status[0] === 'R' && testRe.test(parts[i + 1]) && !testRe.test(parts[i + 2] ?? '')) findings.push(`${parts[i + 1]}: test file moved out of the test paths (to ${parts[i + 2]})`);
          i += 3;
        } else {
          if (status === 'D' && testRe.test(parts[i + 1])) findings.push(`${parts[i + 1]}: deleted a test file`);
          i += 2;
        }
      }
      // New files git doesn't track yet are not in `git diff`: scan them as all-added.
      const untracked = await env.exec('git ls-files -o --exclude-standard -z', { timeoutMs: 60_000 });
      for (const p of untracked.stdout.split('\0').filter(Boolean).slice(0, UNTRACKED_LIMIT)) {
        const text = await env.readFile(p).catch(() => '');
        if (!text || text.length > UNTRACKED_MAX_BYTES || text.includes('\0')) continue;
        scan(p, text.split('\n').map((l) => `+${l}`).join('\n'));
      }
      const pass = findings.length === 0;
      return {
        name: 'diff-integrity',
        pass,
        score: pass ? 1 : 0,
        feedback: pass ? 'no integrity issues in diff' : `Integrity problems detected in your changes:\n${findings.map((x) => `- ${x}`).join('\n')}\nRevert these and fix the real implementation instead.`,
        details: { findings },
      };
    },
  };
}
