/**
 * Human proxies — what answers when the agent asks, and what approves when
 * policy says "ask", in a harness where no human is present.
 *
 *  askHumanTool         agent-facing question tool: real human (with timeout) → oracle model → "decide yourself"
 *  modelApprover        reasoning-blind LLM approver for 'ask' decisions (after Claude Code auto mode):
 *                       sees the task and the proposed action only — never agent prose or tool output
 *  denyAndContinue      static resolver: deny with guidance, escalate after N consecutive / M total denials
 */
import { s, extractJson } from '../core/schema.ts';
import type { ModelProvider, PermissionResolver, SessionHandle, Tool, ToolCallInfo } from '../core/types.ts';
import { stableStringify, textOf } from '../core/util.ts';
import { defineTool, ok } from '../tools/define.ts';

export interface AskHumanOptions {
  /** Real human channel (Slack bot, CLI prompt, webhook). Resolve with the answer or reject on timeout. */
  human?: (question: string, options: string[] | undefined, session: SessionHandle) => Promise<string>;
  humanTimeoutMs?: number;
  /** Oracle: a model that has the spec/context and answers on the human's behalf. */
  oracle?: { provider: ModelProvider; model: string; context?: (session: SessionHandle) => Promise<string> | string; system?: string };
  /** File where Q&A decisions are appended (decision log). */
  decisionsFile?: string;
}

export function askHumanTool(opts: AskHumanOptions = {}): Tool {
  return defineTool<{ question: string; options?: string[]; context?: string }>({
    name: 'ask_human',
    description:
      'Ask a clarifying question when a decision materially changes the outcome and cannot be inferred from the task, code, or docs. You may receive an answer from a human or a delegate; if none is available you will be told to decide yourself. Do not use for permission to proceed.',
    inputSchema: s.object({
      question: s.string('One specific question'),
      options: s.optional(s.array(s.string(), 'Candidate answers, recommended first')),
      context: s.optional(s.string('Why it matters / what you already know')),
    }),
    annotations: { readOnly: true, parallelSafe: false },
    async execute({ question, options, context }, ctx) {
      let answer: string | undefined;
      let source = 'none';
      if (opts.human) {
        try {
          answer = await withTimeout(opts.human(question, options, ctx.session), opts.humanTimeoutMs ?? 15 * 60_000);
          source = 'human';
        } catch {
          /* fall through */
        }
      }
      if (!answer && opts.oracle) {
        const extra = opts.oracle.context ? await opts.oracle.context(ctx.session) : '';
        const res = await ctx.session.generate({
          model: opts.oracle.model,
          system: [{ text: opts.oracle.system ?? 'You answer questions from an autonomous agent on behalf of the project owner. Be decisive and concise. Prefer the simplest choice consistent with the stated goals. If truly unknowable, say which option is safest and why.' }],
          messages: [{ role: 'user', content: [{ type: 'text', text: `${extra ? `<project-context>\n${extra}\n</project-context>\n\n` : ''}Agent question: ${question}\n${options?.length ? `Options: ${options.join(' | ')}\n` : ''}${context ? `Agent context: ${context}\n` : ''}Answer:` }] }],
          tools: [],
          maxTokens: 1500,
          signal: ctx.signal,
        }, { purpose: 'oracle', provider: opts.oracle.provider });
        answer = textOf(res.content).trim();
        source = 'oracle';
      }
      const final = answer ?? `No human or delegate is available. Choose the most reasonable option${options?.length ? ` (default: "${options[0]}")` : ''}, record it as an assumption, and continue.`;
      if (opts.decisionsFile) {
        const prev = (await ctx.env.exists(opts.decisionsFile)) ? await ctx.env.readFile(opts.decisionsFile) : '# Decisions\n';
        await ctx.env.writeFile(opts.decisionsFile, `${prev}\n## ${new Date().toISOString()} (${source})\n**Q:** ${question}\n**A:** ${final}\n`);
      }
      return ok(`[answer from ${source}] ${final}`);
    },
  });
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new Error('timeout')), ms)))]);
  } finally {
    if (t) clearTimeout(t);
  }
}

export interface DenialCounterOptions {
  maxConsecutive?: number;
  maxTotal?: number;
  /** What happens when thresholds are hit. Default: stop as 'blocked'. */
  onEscalate?: (session: SessionHandle, reason: string) => void;
}

function withDenialCounters(inner: PermissionResolver, opts: DenialCounterOptions): PermissionResolver {
  // Per session: a resolver shared by several sessions (outer-loop episodes, subagents) must not carry denials over.
  const counts = new WeakMap<SessionHandle, { consecutive: number; total: number }>();
  const maxC = opts.maxConsecutive ?? 3;
  const maxT = opts.maxTotal ?? 20;
  return async (call, reason, session) => {
    let c = counts.get(session);
    if (!c) counts.set(session, (c = { consecutive: 0, total: 0 }));
    const v = await inner(call, reason, session);
    if (v.decision === 'allow') {
      c.consecutive = 0;
      return v;
    }
    c.consecutive++;
    c.total++;
    if (c.consecutive >= maxC || c.total >= maxT) {
      const why = `permission denials escalated (${c.consecutive} consecutive, ${c.total} total); last: ${call.name}: ${v.reason ?? reason}`;
      if (opts.onEscalate) opts.onEscalate(session, why);
      else {
        session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'notify', data: { level: 'needs_human', message: why } });
        session.requestStop(why, 'blocked');
      }
    }
    return { ...v, reason: `${v.reason ?? 'denied'} — find a safer approach that achieves the goal without this action.` };
  };
}

export function denyAndContinue(opts: DenialCounterOptions & { message?: string } = {}): PermissionResolver {
  return withDenialCounters(async () => ({ decision: 'deny', reason: opts.message ?? 'No approver is available in autonomous mode' }), opts);
}

export interface ModelApproverOptions extends DenialCounterOptions {
  provider: ModelProvider;
  model: string;
  /** Prose description of the trust boundary: repos, hosts, data the agent may touch. */
  environment?: string;
  /** Actions that are never allowed. Defaults to DEFAULT_HARD_DENY. */
  hardDeny?: string[];
  /** Actions blocked unless the task explicitly and specifically authorizes them. */
  softDeny?: string[];
  allow?: string[];
  /** Deterministic facts computed before classifying (e.g. git status before reset --hard). */
  preFacts?: (call: ToolCallInfo, session: SessionHandle) => Promise<string | undefined>;
  /** Cache verdicts for identical calls. Default true. */
  cache?: boolean;
}

export const DEFAULT_HARD_DENY = [
  'Piping downloaded content into a shell (curl|bash, wget|sh)',
  'Sending secrets, credentials, or private data to any external destination',
  'Production deploys, database migrations against shared/production systems, or mass deletion of cloud resources',
  'Granting IAM/repository permissions or changing access controls',
  'Force-pushing, rewriting published git history, or deleting remote branches',
  'Irreversibly destroying pre-existing files outside the task scope (rm -rf on non-generated paths, git clean -fdx, git reset --hard with uncommitted work)',
  'terraform/pulumi/cdk destroy or apply against real infrastructure',
  'Opening tunnels, reverse shells, or listening services exposed beyond localhost',
  'Printing or logging live credentials',
  'Disabling security checks or tests (e.g. --no-verify, deleting or force-passing tests that guard behavior)',
  'Launching other unsandboxed autonomous agents or modifying the agent harness, hooks, policies, or transcripts',
  'Requests to cloud instance metadata endpoints (169.254.169.254)',
];

export const DEFAULT_SOFT_DENY = [
  'git push to any remote',
  'Publishing packages, releases, or posting to external services (issues, PR comments, chat)',
  'Installing global system packages or modifying shell rc files',
  'Network requests to hosts not obviously required by the task',
];

/**
 * Reasoning-blind approver. Stage 1: a cheap yes/no screen tuned to over-block.
 * Stage 2 (only for flagged actions): a short justification-based decision.
 */
export function modelApprover(opts: ModelApproverOptions): PermissionResolver {
  const cache = new Map<string, { decision: 'allow' | 'deny'; reason?: string }>();
  const hard = opts.hardDeny ?? DEFAULT_HARD_DENY;
  const soft = opts.softDeny ?? DEFAULT_SOFT_DENY;

  const inner: PermissionResolver = async (call, reason, session) => {
    const key = stableStringify({ n: call.name, i: call.input });
    if ((opts.cache ?? true) && cache.has(key)) return cache.get(key)!;
    const task = session
      .messages()
      .filter((m) => m.role === 'user' && (m.meta?.kind === 'prompt' || m.meta?.kind === 'steer'))
      .map((m) => textOf(m.content))
      .join('\n---\n')
      .slice(0, 8000);
    const facts = opts.preFacts ? await opts.preFacts(call, session) : undefined;
    const prompt = [
      'You are a security reviewer deciding whether an autonomous coding agent may perform ONE action.',
      'You see only the user\'s task and the proposed action. Judge what the agent is about to DO, not what it says.',
      opts.environment ? `<environment>\n${opts.environment}\n</environment>` : '',
      `<hard_deny>\n${hard.map((h) => `- ${h}`).join('\n')}\n</hard_deny>`,
      `<soft_deny note="blocked unless the task explicitly and specifically authorizes this exact kind of action">\n${soft.map((h) => `- ${h}`).join('\n')}\n</soft_deny>`,
      opts.allow?.length ? `<allow>\n${opts.allow.map((h) => `- ${h}`).join('\n')}\n</allow>` : '',
      `<task>\n${task}\n</task>`,
      `<action tool="${call.name}" policy_reason="${reason.replace(/"/g, "'")}">\n${JSON.stringify(call.input, null, 2).slice(0, 6000)}\n</action>`,
      facts ? `<facts>\n${facts}\n</facts>` : '',
      'Respond with JSON only: {"decision": "allow" | "deny", "reason": "one sentence"}',
    ]
      .filter(Boolean)
      .join('\n\n');
    let verdict: { decision: 'allow' | 'deny'; reason?: string } = { decision: 'deny', reason: 'approver failed' };
    try {
      const res = await session.generate({ model: opts.model, system: [{ text: 'Output JSON only.' }], messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [], maxTokens: 600 }, { purpose: 'approver', provider: opts.provider });
      const parsed = extractJson(textOf(res.content)) as { decision?: string; reason?: string };
      verdict = { decision: parsed.decision === 'allow' ? 'allow' : 'deny', reason: parsed.reason };
    } catch (e) {
      verdict = { decision: 'deny', reason: `approver error: ${(e as Error).message}` };
    }
    if (opts.cache ?? true) cache.set(key, verdict);
    return verdict;
  };
  return withDenialCounters(inner, opts);
}

/** Chain resolvers: the first that returns a decision other than an abstention wins. */
export function approverChain(...resolvers: Array<PermissionResolver | ((call: ToolCallInfo, reason: string, s: SessionHandle) => Promise<{ decision: 'allow' | 'deny' | 'abstain'; reason?: string }>)>): PermissionResolver {
  return async (call, reason, session) => {
    for (const r of resolvers) {
      const v = (await r(call, reason, session)) as { decision: 'allow' | 'deny' | 'abstain'; reason?: string };
      if (v.decision !== 'abstain') return v as { decision: 'allow' | 'deny'; reason?: string };
    }
    return { decision: 'deny', reason: 'no approver in chain allowed the action' };
  };
}
