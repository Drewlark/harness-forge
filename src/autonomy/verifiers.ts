/**
 * Verifiers — objective checks that decide whether work is actually done.
 *
 * Used by stop gates (inside a session), outer loops (between sessions), and
 * evals (after a run). Prefer programmatic verifiers (tests, type checks,
 * linters, file assertions); use LLM judges for what code can't check, and run
 * judges in a FRESH context — self-critique inside the working context is far
 * weaker than an independent reviewer.
 */
import type { Environment, ModelProvider, ModelRequest, SessionHandle, Message } from '../core/types.ts';
import { extractJson, s, validate } from '../core/schema.ts';
import { textOf, truncateMiddle } from '../core/util.ts';
import { getTodos } from '../tools/todo.ts';

export interface VerificationResult {
  name: string;
  pass: boolean;
  /** Actionable feedback for the agent when failing (what failed, where, output tail). */
  feedback: string;
  /** Optional 0..1 score for progress tracking / hill climbing. */
  score?: number;
  details?: unknown;
  durationMs?: number;
}

export interface VerifyContext {
  env: Environment;
  session?: SessionHandle;
  finalText?: string;
  signal?: AbortSignal;
  /** Caller-specific context, e.g. the outer loop passes `{ task }`. */
  meta?: Record<string, unknown>;
}

export interface Verifier {
  name: string;
  /** Cheap verifiers run first; expensive ones only when cheap ones pass (if gate uses 'fail-fast'). */
  cost?: 'cheap' | 'expensive';
  verify(ctx: VerifyContext): Promise<VerificationResult>;
}

export function commandVerifier(opts: {
  name?: string;
  command: string;
  cwd?: string;
  timeoutMs?: number;
  /** Default: exit code 0. */
  /** Never consulted for a command killed by its timeout: an unfinished check cannot pass. */
  passWhen?: (r: { exitCode: number; stdout: string; stderr: string; timedOut?: boolean }) => boolean;
  /** Extract a 0..1 score from output, e.g. parse "12 passed, 3 failed". */
  score?: (r: { exitCode: number; stdout: string; stderr: string }) => number | undefined;
  feedbackChars?: number;
  hint?: string;
}): Verifier {
  const name = opts.name ?? `command:${opts.command}`;
  return {
    name,
    cost: 'expensive',
    async verify({ env, signal }) {
      const t = Date.now();
      const r = await env.exec(opts.command, { cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? 600_000, signal });
      const pass = !r.timedOut && (opts.passWhen ? opts.passWhen(r) : r.exitCode === 0);
      const out = truncateMiddle(`${r.stdout}\n${r.stderr}`.trim(), opts.feedbackChars ?? 6000, 'of output omitted').text;
      return {
        name,
        pass,
        score: opts.score?.(r) ?? (pass ? 1 : 0),
        feedback: pass ? `\`${opts.command}\` passed.` : `\`${opts.command}\` failed (exit ${r.exitCode}${r.timedOut ? ', timed out' : ''}).${opts.hint ? ` ${opts.hint}` : ''}\n${out}`,
        details: { exitCode: r.exitCode, timedOut: r.timedOut },
        durationMs: Date.now() - t,
      };
    },
  };
}

/** Parse common test-runner summaries into a pass ratio (pytest, jest/vitest, node:test, go test, cargo). */
export function testScoreFromOutput(text: string): number | undefined {
  const num = (re: RegExp) => {
    const m = text.match(re);
    return m ? Number(m[1]) : 0;
  };
  const passed = num(/(\d+) passed/) || num(/ℹ pass (\d+)/) || num(/Tests:\s+(?:\d+ failed, )?(\d+) passed/) || num(/test result: \w+\. (\d+) passed/);
  const failed = num(/(\d+) failed/) || num(/ℹ fail (\d+)/);
  if (!passed && !failed) return undefined;
  return passed / (passed + failed);
}

export function fileVerifier(opts: { name?: string; mustExist?: string[]; mustNotExist?: string[]; contains?: Array<{ path: string; pattern: string | RegExp }> }): Verifier {
  const name = opts.name ?? 'files';
  return {
    name,
    cost: 'cheap',
    async verify({ env }) {
      const problems: string[] = [];
      for (const p of opts.mustExist ?? []) if (!(await env.exists(p))) problems.push(`missing required file ${p}`);
      for (const p of opts.mustNotExist ?? []) if (await env.exists(p)) problems.push(`file ${p} must not exist`);
      for (const c of opts.contains ?? []) {
        const text = (await env.exists(c.path)) ? await env.readFile(c.path) : '';
        const re = typeof c.pattern === 'string' ? new RegExp(c.pattern) : c.pattern;
        if (!re.test(text)) problems.push(`${c.path} does not match ${re}`);
      }
      return { name, pass: problems.length === 0, feedback: problems.length ? problems.join('\n') : 'file checks passed', score: problems.length ? 0 : 1 };
    },
  };
}

export function todoVerifier(): Verifier {
  return {
    name: 'todos-complete',
    cost: 'cheap',
    async verify({ session }) {
      const todos = session ? getTodos(session) : [];
      const open = todos.filter((t) => t.status === 'pending' || t.status === 'in_progress' || t.status === 'blocked');
      return {
        name: 'todos-complete',
        pass: open.length === 0,
        score: todos.length ? 1 - open.length / todos.length : 1,
        feedback: open.length ? `Unfinished todo items:\n${open.map((t) => `- [${t.status}] ${t.id}. ${t.content}`).join('\n')}\nFinish them or mark cancelled with a reason.` : 'all todos complete',
      };
    },
  };
}

export function customVerifier(name: string, fn: (ctx: VerifyContext) => Promise<boolean | Omit<VerificationResult, 'name'>>, cost: Verifier['cost'] = 'cheap'): Verifier {
  return {
    name,
    cost,
    async verify(ctx) {
      const r = await fn(ctx);
      if (typeof r === 'boolean') return { name, pass: r, feedback: r ? `${name} passed` : `${name} failed`, score: r ? 1 : 0 };
      return { name, ...r };
    },
  };
}

export interface JudgeOptions {
  name?: string;
  provider: ModelProvider;
  model: string;
  /** What "done" means. Be specific and checkable. */
  rubric: string;
  /** Evidence given to the judge. Default: task + final answer + git diff (if a repo). */
  evidence?: (ctx: VerifyContext) => Promise<string>;
  /** Minimum score (0..1) to pass. Default 0.8. */
  threshold?: number;
  maxEvidenceChars?: number;
}

/**
 * LLM-as-judge in a fresh context. Returns structured verdicts and concrete
 * remaining issues so the working agent gets actionable feedback.
 */
export function llmJudgeVerifier(opts: JudgeOptions): Verifier {
  const name = opts.name ?? 'llm-judge';
  const schema = s.object({
    score: s.number('0..1 how completely the rubric is satisfied', { minimum: 0, maximum: 1 }),
    pass: s.boolean(),
    issues: s.array(s.string(), 'Concrete remaining problems; empty if none'),
    reasoning: s.string('Brief justification'),
  });
  return {
    name,
    cost: 'expensive',
    async verify(ctx) {
      const evidence = opts.evidence ? await opts.evidence(ctx) : await defaultEvidence(ctx);
      const prompt = [
        'You are a strict, independent reviewer verifying whether an autonomous agent actually completed its task.',
        'Do not trust the agent\'s own claims of success; check the evidence. Watch for: stubbed or hardcoded implementations, disabled/deleted/weakened tests, TODOs left behind, requirements silently skipped, and claims not backed by evidence.',
        `\n<rubric>\n${opts.rubric}\n</rubric>`,
        `\n<evidence>\n${truncateMiddle(evidence, opts.maxEvidenceChars ?? 120_000).text}\n</evidence>`,
        '\nRespond with ONLY a JSON object: {"score": number 0..1, "pass": boolean, "issues": string[], "reasoning": string}.',
      ].join('\n');
      const t = Date.now();
      const req: ModelRequest = {
        model: opts.model,
        system: [{ text: 'You are a meticulous verification judge. Output JSON only.' }],
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        tools: [],
        maxTokens: 4000,
        signal: ctx.signal,
      };
      const res = ctx.session ? await ctx.session.generate(req, { purpose: `verifier:${name}`, provider: opts.provider }) : await opts.provider.generate(req);
      let verdict: { score: number; pass: boolean; issues: string[]; reasoning: string };
      try {
        const parsed = extractJson(textOf(res.content));
        if (validate(schema, parsed).length) throw new Error('schema');
        verdict = parsed as typeof verdict;
      } catch {
        return { name, pass: false, score: 0, feedback: `Judge output was unparseable; treating as not verified.\n${textOf(res.content).slice(0, 500)}`, durationMs: Date.now() - t };
      }
      const pass = verdict.pass && verdict.score >= (opts.threshold ?? 0.8);
      return {
        name,
        pass,
        score: verdict.score,
        feedback: pass ? `Reviewer approved (score ${verdict.score}).` : `Independent reviewer found remaining issues (score ${verdict.score}):\n${verdict.issues.map((i) => `- ${i}`).join('\n')}\n${verdict.reasoning}`,
        details: verdict,
        durationMs: Date.now() - t,
      };
    },
  };
}

async function defaultEvidence(ctx: VerifyContext): Promise<string> {
  const parts: string[] = [];
  const msgs: readonly Message[] = ctx.session?.messages() ?? [];
  const task = msgs.find((m) => m.meta?.kind === 'prompt' || m.meta?.kind === 'summary' || m.meta?.kind === 'handoff');
  if (task) parts.push(`## Task\n${textOf(task.content)}`);
  if (ctx.finalText) parts.push(`## Agent's final message\n${ctx.finalText}`);
  const diff = await ctx.env.exec('git rev-parse --is-inside-work-tree >/dev/null 2>&1 && (git status --short; git diff HEAD --stat; git diff HEAD)', { timeoutMs: 60_000 }).catch(() => null);
  if (diff && diff.exitCode === 0 && diff.stdout.trim()) parts.push(`## Workspace changes (git)\n${diff.stdout}`);
  return parts.join('\n\n');
}

export async function runVerifiers(verifiers: Verifier[], ctx: VerifyContext, mode: 'all' | 'fail-fast' = 'fail-fast'): Promise<VerificationResult[]> {
  const ordered = [...verifiers].sort((a, b) => (a.cost === 'expensive' ? 1 : 0) - (b.cost === 'expensive' ? 1 : 0));
  const results: VerificationResult[] = [];
  for (const v of ordered) {
    let r: VerificationResult;
    try {
      r = await v.verify(ctx);
    } catch (e) {
      r = { name: v.name, pass: false, feedback: `verifier ${v.name} crashed: ${(e as Error).message}`, score: 0 };
    }
    results.push(r);
    if (!r.pass && mode === 'fail-fast') break;
  }
  return results;
}
