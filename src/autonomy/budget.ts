/**
 * Budget governor — hard and soft limits on cost, tokens, turns, tool calls and
 * wall-clock. Soft limit: tell the agent to prioritize and wrap up. Hard limit:
 * one grace turn to summarize, then stop with status 'budget_exceeded'. With `announce`, the agent
 * is also told its limits up front, with advice on spending fewer calls (see budgetBrief).
 *
 * A BudgetPool can be shared by a parent and all its subagents / outer-loop
 * iterations so fan-out cannot silently multiply spend.
 */
import type { HarnessPlugin, SessionHandle, Usage } from '../core/types.ts';

export interface BudgetLimits {
  maxCostUsd?: number;
  maxTokens?: number; // input+output (including cache) across calls
  maxTurns?: number;
  maxToolCalls?: number;
  maxWallClockMs?: number;
}

export class BudgetPool {
  readonly limits: BudgetLimits;
  readonly startedAt = Date.now();
  costUsd = 0;
  tokens = 0;
  turns = 0;
  toolCalls = 0;

  constructor(limits: BudgetLimits) {
    this.limits = limits;
  }

  recordModel(u: Usage, costUsd: number): void {
    this.costUsd += costUsd;
    this.tokens += u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    this.turns += 1;
  }

  recordTool(): void {
    this.toolCalls += 1;
  }

  /** Fraction used per dimension (0..∞). */
  usage(): Record<string, { used: number; limit: number; ratio: number }> {
    const out: Record<string, { used: number; limit: number; ratio: number }> = {};
    const add = (k: string, used: number, limit?: number) => {
      if (limit) out[k] = { used, limit, ratio: used / limit };
    };
    add('costUsd', this.costUsd, this.limits.maxCostUsd);
    add('tokens', this.tokens, this.limits.maxTokens);
    add('turns', this.turns, this.limits.maxTurns);
    add('toolCalls', this.toolCalls, this.limits.maxToolCalls);
    add('wallClockMs', Date.now() - this.startedAt, this.limits.maxWallClockMs);
    return out;
  }

  worst(): { dimension: string; used: number; limit: number; ratio: number } | null {
    let w: { dimension: string; used: number; limit: number; ratio: number } | null = null;
    for (const [dimension, v] of Object.entries(this.usage())) if (!w || v.ratio > w.ratio) w = { dimension, ...v };
    return w;
  }

  exhausted(): boolean {
    const w = this.worst();
    return !!w && w.ratio >= 1;
  }

  describe(): string {
    return Object.entries(this.usage())
      .map(([k, v]) => `${k}: ${k === 'costUsd' ? `$${v.used.toFixed(2)}/$${v.limit}` : k === 'wallClockMs' ? `${Math.round(v.used / 60000)}m/${Math.round(v.limit / 60000)}m` : `${Math.round(v.used)}/${v.limit}`}`)
      .join(', ');
  }
}

function emitBudget(session: SessionHandle, level: 'warning' | 'exhausted' | 'stop', w: { dimension: string; used: number; limit: number; ratio: number }): void {
  session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'budget', data: { level, ...w } });
}

export interface BudgetGovernorOptions extends BudgetLimits {
  pool?: BudgetPool;
  /** Soft warning thresholds (fractions). Default [0.5, 0.8]. */
  warnAt?: number[];
  /** Grace turns after exhaustion to wrap up before a hard stop. Default 1. */
  graceTurns?: number;
  /** Show remaining budget to the agent in reminders. Default true. */
  visibleToAgent?: boolean;
  /**
   * State the limits in the system prompt from the start (see budgetBrief). Default false: in a
   * pilot (bench/exp4/RESULTS.md) it cut model calls but not cost. Needs visibleToAgent.
   */
  announce?: boolean;
}

/**
 * A system-prompt section stating the run's limits and how to work within them, or null when
 * there are none. Without it the agent learns of a limit only at the 50% warning, and works in
 * many small steps (one read, one edit, one test run per response) that cost a model call each.
 */
export function budgetBrief(limits: BudgetLimits): string | null {
  const parts = [
    limits.maxTurns && `${limits.maxTurns} model calls (each of your responses is one)`,
    limits.maxToolCalls && `${limits.maxToolCalls} tool calls`,
    limits.maxCostUsd && `$${limits.maxCostUsd} of model cost`,
    limits.maxTokens && `${limits.maxTokens} tokens`,
    limits.maxWallClockMs && `${Math.round(limits.maxWallClockMs / 60_000)} minutes`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return [
    `# Budget`,
    `This run has fixed limits: ${parts.join(', ')}. When one is reached you get one response to wrap up, then the run stops, finished or not.`,
    `Spend calls on progress: read several files with one command, make all the changes a file needs in one edit (or rewrite it whole), and run the tests after a group of related changes rather than after each one. Do not skip a check the task needs to save calls.`,
  ].join('\n');
}

export function budgetGovernor(opts: BudgetGovernorOptions): HarnessPlugin {
  const pool = opts.pool ?? new BudgetPool(opts);
  const warnAt = [...(opts.warnAt ?? [0.5, 0.8])].sort();
  const warned = new Set<number>();
  const grace = opts.graceTurns ?? 1;
  let wrapUpTurn: number | null = null;
  const visible = opts.visibleToAgent ?? true;
  const brief = visible && (opts.announce ?? false) ? budgetBrief(pool.limits) : null;

  const check = (session: SessionHandle, phase: 'model' | 'tool' | 'turn') => {
    const w = pool.worst();
    if (!w) return;
    if (w.ratio >= 1) {
      if (wrapUpTurn === null) {
        wrapUpTurn = session.turn;
        emitBudget(session, 'exhausted', w);
        session.state.set('budget.wrapUp', true);
        return {
          addContext: `BUDGET EXHAUSTED (${pool.describe()}). Stop starting new work. In your next response, save any essential state (notes/todos), then give a final summary of what is done, what is not, and the next steps.`,
        };
      }
      // The model must get to respond to the wrap-up message: at turn.start the grace turn hasn't happened yet.
      const elapsed = session.turn - wrapUpTurn;
      if (phase === 'turn' ? elapsed > grace : elapsed >= grace) {
        emitBudget(session, 'stop', w);
        return { stopSession: { reason: `budget exhausted: ${w.dimension} ${Math.round(w.used)}/${w.limit}`, status: 'budget_exceeded' as const } };
      }
      return;
    }
    for (const t of warnAt) {
      if (w.ratio >= t && !warned.has(t)) {
        warned.add(t);
        if (!visible) return;
        emitBudget(session, 'warning', w);
        return { addContext: `Budget check: ${Math.round(w.ratio * 100)}% of ${w.dimension} used (${pool.describe()}). ${t >= 0.8 ? 'Prioritize the most important remaining work and plan to finish soon.' : 'Stay focused on the core task.'}` };
      }
    }
  };

  return {
    name: 'budget',
    ...(brief ? { systemSections: [{ id: 'budget', order: 800, text: brief }] } : {}),
    setup(session) {
      session.state.set('budget.pool', pool);
    },
    hooks: [
      {
        event: 'model.response',
        name: 'budget:model',
        priority: 50,
        handler: ({ payload, session }) => {
          pool.recordModel(payload.response.usage, payload.costUsd);
          return check(session, 'model') ?? undefined;
        },
      },
      {
        event: 'tool.result',
        name: 'budget:tool',
        priority: 50,
        handler: ({ session }) => {
          pool.recordTool();
          return check(session, 'tool') ?? undefined;
        },
      },
      {
        event: 'turn.start',
        name: 'budget:clock',
        priority: 50,
        handler: ({ session }) => {
          // Wall-clock can expire while tools run; enforce at turn boundaries too.
          return check(session, 'turn') ?? undefined;
        },
      },
    ],
  };
}
