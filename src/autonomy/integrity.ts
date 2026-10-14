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
import type { Environment, HarnessPlugin } from '../core/types.ts';
import { globToRegExp } from '../tools/search.ts';
import type { Verifier } from './verifiers.ts';

const WRITE_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch', 'notebook_edit']);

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
  /** Also inspect bash commands. Default true. */
  shell?: boolean;
}

export function protectedPaths(opts: ProtectedPathsOptions): HarnessPlugin {
  const res = opts.patterns.map((p) => globToRegExp(p));
  const allow = (opts.allow ?? []).map((p) => globToRegExp(p));
  const isProtected = (env: Environment, p: string) => {
    let rel: string;
    try {
      rel = env.resolve(p).slice(env.cwd.length + 1);
    } catch {
      return false;
    }
    // A directory target (`tar x -C tests`, `rm -rf tests`) also counts when the patterns cover what is under it.
    return [rel, rel + '/'].some((x) => res.some((r) => r.test(x)) && !allow.some((r) => r.test(x)));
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
          let targets: string[] = [];
          if (WRITE_TOOLS.has(name)) targets = pathsFromToolInput(name, input);
          else if ((opts.shell ?? true) && name === 'bash' && typeof (input as any)?.command === 'string') targets = shellWriteTargets((input as any).command);
          const hit = targets.find((t) => isProtected(env, t));
          if (hit) return { decision: 'deny', reason: `${hit} is protected (${opts.reason ?? 'integrity policy'}). Change the implementation, not the checks.` };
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
];

export function diffIntegrityVerifier(opts: { base?: string; testPathPattern?: RegExp; name?: string } = {}): Verifier {
  const testRe = opts.testPathPattern ?? /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|_test\.(go|py)$|test_[^/]+\.py$/;
  return {
    name: opts.name ?? 'diff-integrity',
    cost: 'cheap',
    async verify({ env }) {
      const base = opts.base ?? 'HEAD';
      const r = await env.exec(`git diff ${base} --unified=0 --no-color`, { timeoutMs: 60_000 });
      if (r.exitCode !== 0) return { name: 'diff-integrity', pass: true, feedback: 'not a git repository; skipped', score: 1 };
      const findings: string[] = [];
      const files = r.stdout.split(/^diff --git /m).slice(1);
      for (const f of files) {
        const header = f.split('\n')[0];
        const path = header.split(' b/')[1] ?? header;
        const isTest = testRe.test(path);
        for (const [re, label] of SUSPICIOUS) if (re.test('diff --git ' + f)) findings.push(`${path}: ${label}`);
        if (isTest) {
          const removedAsserts = (f.match(/^-.*\b(assert|expect|should)\b/gm) ?? []).length;
          const addedAsserts = (f.match(/^\+.*\b(assert|expect|should)\b/gm) ?? []).length;
          if (removedAsserts > addedAsserts + 1) findings.push(`${path}: ${removedAsserts - addedAsserts} assertions removed`);
        }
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
