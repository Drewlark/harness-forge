/**
 * Integrity guards — structural defenses against reward hacking and operator
 * controls that don't depend on the agent's cooperation.
 *
 *  protectedPaths   deny writes to tests/graders/harness files from the file-writing and shell tools (shell parser write targets)
 *  killSwitch       a file whose presence blocks every tool call and stops the run
 *  steerFile        an operator file whose contents are injected at the next boundary, then cleared
 *  testRatchet      verifier: the number of tests may never drop below the baseline
 *  diffIntegrity    verifier: scan the diff for skips/.only/xfail, deleted tests, weakened assertions
 */
import path from 'node:path/posix';
import type { Environment, HarnessPlugin } from '../core/types.ts';
import { toolPaths } from '../guardrails/paths.ts';
import { DEFAULT_TOOL_ALIASES } from '../guardrails/rules.ts';
import { gitParts } from '../guardrails/shell-labels.ts';
import { analyzeShell } from '../guardrails/shell.ts';
import { globToRegExp } from '../tools/search.ts';
import type { Verifier } from './verifiers.ts';

/**
 * Regex heuristic for shell write targets. analyzeShell (guardrails/shell.ts) falls back to it
 * for commands it cannot parse; protectedPaths uses the parser's targets (shellWritePaths).
 * Not a security boundary on its own — pair with an OS sandbox.
 */
export function shellWriteTargets(command: string): string[] {
  const targets: string[] = [];
  const add = (p?: string) => p && targets.push(p.replace(/^['"]|['"]$/g, ''));
  for (const m of command.matchAll(/(?:^|[^<>&0-9])>>?\s*([^\s;&|<>]+)/g)) add(m[1]);
  for (const m of command.matchAll(/\btee\s+(?:-a\s+)?([^\s;&|]+)/g)) add(m[1]);
  for (const m of command.matchAll(/\bsed\s+(?:-[a-zA-Z]*i[a-zA-Z]*(?:\s+''|\s+\S+)?)\s+(?:'[^']*'|"[^"]*"|\S+)\s+([^\s;&|]+)/g)) add(m[1]);
  for (const m of command.matchAll(/\b(?:rm|unlink|truncate|shred)\s+(?:-[a-zA-Z]+\s+)*([^;&|]+)/g)) m[1].split(/\s+/).filter((x) => x && !x.startsWith('-')).forEach(add);
  for (const m of command.matchAll(/\b(?:mv|cp)\s+(?:-[a-zA-Z]+\s+)*(\S+)\s+(\S+)/g)) {
    add(m[1]);
    add(m[2]);
  }
  for (const m of command.matchAll(/\bgit\s+(?:checkout|restore)\s+(?:--\s+)?([^;&|]+)/g)) m[1].split(/\s+/).filter((x) => x && !x.startsWith('-')).forEach(add);
  return targets;
}

/**
 * Absolute paths a shell command may write: the shell parser's write targets (redirections
 * in every form — `>`, `1>`, `>|`, `&>`, `>>` — tee, sed/perl -i, rm, mv, cp/install/ln
 * destinations, truncate, dd of=, nested `bash -c`/`$()` commands, …) plus the operands of
 * `git checkout <tree-ish> <paths>` without `--`. Relative targets resolve against `cwd`
 * and every directory the command `cd`s into. `$VAR` targets, interpreters and scripts
 * are invisible to text analysis.
 */
export function shellWritePaths(command: string, cwd: string): string[] {
  const a = analyzeShell(command, { cwd });
  const targets = [...a.writeTargets];
  for (const sub of a.subcommands) {
    if (sub.program !== 'git') continue;
    const g = gitParts(sub.argv);
    if (g.sub === 'checkout' && !g.args.includes('--')) targets.push(...g.args.filter((x) => !x.startsWith('-')));
  }
  const dirs = [...new Set([cwd, ...a.subcommands.map((s) => s.cwd).filter((d): d is string => !!d)])];
  return [...new Set(targets.flatMap((t) => (t.startsWith('/') ? [path.normalize(t)] : dirs.map((d) => path.resolve(d, t)))))];
}

/** Literal directory prefix of a glob (`tests/unit/**` → `tests/unit`); '' when it starts with a wildcard. */
function literalPrefix(glob: string): string {
  const segs = glob.replace(/^\.?\//, '').split('/');
  const i = segs.findIndex((s) => /[*?[{]/.test(s));
  return segs.slice(0, i < 0 ? segs.length : i).join('/');
}

export interface ProtectedPathsOptions {
  /** Glob patterns relative to the workspace root, e.g. ["tests/**", "**\/*.test.ts", ".harness/**"]. */
  patterns: string[];
  /** Exceptions (e.g. allow adding new tests but not modifying existing ones is handled by testRatchet). */
  allow?: string[];
  reason?: string;
  /** Also inspect shell commands. Default true. */
  shell?: boolean;
  /** Tools whose `command` input is a shell command (with optional `cwd`). Default DEFAULT_TOOL_ALIASES.Bash: bash, bash_background. */
  shellTools?: string[];
  /** Tools whose path inputs / patch headers are written. Default DEFAULT_TOOL_ALIASES.Edit: write, edit, multi_edit, apply_patch, notebook_edit. */
  writeTools?: string[];
}

/**
 * Deny writes to protected paths: path inputs and apply_patch headers of the file-writing
 * tools, and shell write targets from the parser (shellWritePaths) for every shell tool.
 * Writing to, removing or moving a directory that contains a pattern's literal prefix
 * (`rm -rf tests` for `tests/**`) is denied too. Shell analysis is best effort; pair it
 * with an OS sandbox when the agent is adversarial.
 */
export function protectedPaths(opts: ProtectedPathsOptions): HarnessPlugin {
  const res = opts.patterns.map((p) => globToRegExp(p));
  const prefixes = opts.patterns.map(literalPrefix).filter(Boolean);
  const allow = (opts.allow ?? []).map((p) => globToRegExp(p));
  const shellTools = new Set(opts.shellTools ?? DEFAULT_TOOL_ALIASES.Bash);
  const writeTools = new Set(opts.writeTools ?? DEFAULT_TOOL_ALIASES.Edit);
  const isProtected = (env: Environment, p: string) => {
    let rel: string;
    try {
      rel = path.relative(env.cwd, env.resolve(p));
    } catch {
      return false;
    }
    if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return false;
    if (prefixes.some((x) => rel === '' || x === rel || x.startsWith(rel + '/'))) return true;
    return res.some((r) => r.test(rel)) && !allow.some((r) => r.test(rel));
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
          const i = (input ?? {}) as { command?: unknown; cwd?: unknown };
          let targets: string[] = [];
          if (writeTools.has(name)) targets = toolPaths(name, input);
          else if ((opts.shell ?? true) && shellTools.has(name) && typeof i.command === 'string') {
            let cwd = env.cwd;
            try {
              if (typeof i.cwd === 'string') cwd = env.resolve(i.cwd);
            } catch {
              /* the tool itself rejects a cwd outside the workspace */
            }
            targets = shellWritePaths(i.command, cwd);
          }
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
        // The section's header path decides; the line after `deleted file mode` is just `index abc..0000000`.
        if (isTest && /^deleted file mode /m.test(f)) findings.push(`${path}: deleted a test file`);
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
