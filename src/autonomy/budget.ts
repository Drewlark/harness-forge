/**
 * Budget governor — hard and soft limits on cost, tokens, turns, tool calls and
 * wall-clock. Soft limit: tell the agent to prioritize and wrap up. Hard limit:
 * one grace turn to summarize, then stop with status 'budget_exceeded'.
 *
 * A BudgetPool can be shared by a parent and all its subagents / outer-loop
 * iterations so fan-out cannot silently multiply spend.
 */
import type { HarnessPlugin, SessionHandle, Usage } from '../core/types.ts';

export interface BudgetLimits {
  maxCostUsd?: number;
  maxTokens?: number; // input+output (including cache) across calls
  maxOutputTokens?: number; // generated tokens only: a compute budget that, unlike wall-clock, doesn't depend on decode speed
  maxTurns?: number;
  maxToolCalls?: number;
  maxWallClockMs?: number;
}

export class BudgetPool {
  readonly limits: BudgetLimits;
  readonly startedAt = Date.now();
  costUsd = 0;
  tokens = 0;
  outputTokens = 0;
  turns = 0;
  toolCalls = 0;

  constructor(limits: BudgetLimits) {
    this.limits = limits;
  }

  recordModel(u: Usage, costUsd: number): void {
    this.costUsd += costUsd;
    this.tokens += u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    this.outputTokens += u.outputTokens;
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
    add('outputTokens', this.outputTokens, this.limits.maxOutputTokens);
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
}

export function budgetGovernor(opts: BudgetGovernorOptions): HarnessPlugin {
  const pool = opts.pool ?? new BudgetPool(opts);
  const warnAt = [...(opts.warnAt ?? [0.5, 0.8])].sort();
  const grace = opts.graceTurns ?? 1;
  // Per session (the pool itself may be shared on purpose): warnings and the wrap-up turn belong to one session.
  const sessions = new WeakMap<SessionHandle, { warned: Set<number>; wrapUpTurn: number | null }>();
  const visible = opts.visibleToAgent ?? true;

  const check = (session: SessionHandle, phase: 'model' | 'tool' | 'turn') => {
    const w = pool.worst();
    if (!w) return;
    let st = sessions.get(session);
    if (!st) sessions.set(session, (st = { warned: new Set(), wrapUpTurn: null }));
    if (w.ratio >= 1) {
      if (st.wrapUpTurn === null) {
        st.wrapUpTurn = session.turn;
        emitBudget(session, 'exhausted', w);
        session.state.set('budget.wrapUp', true);
        return {
          addContext: `BUDGET EXHAUSTED (${pool.describe()}). Stop starting new work. In your next response, save any essential state (notes/todos), then give a final summary of what is done, what is not, and the next steps.`,
        };
      }
      // The model must get to respond to the wrap-up message: at turn.start the grace turn hasn't happened yet.
      const elapsed = session.turn - st.wrapUpTurn;
      if (phase === 'turn' ? elapsed > grace : elapsed >= grace) {
        emitBudget(session, 'stop', w);
        return { stopSession: { reason: `budget exhausted: ${w.dimension} ${Math.round(w.used)}/${w.limit}`, status: 'budget_exceeded' as const } };
      }
      return;
    }
    for (const t of warnAt) {
      if (w.ratio >= t && !st.warned.has(t)) {
        st.warned.add(t);
        if (!visible) return;
        emitBudget(session, 'warning', w);
        return { addContext: `Budget check: ${Math.round(w.ratio * 100)}% of ${w.dimension} used (${pool.describe()}). ${t >= 0.8 ? 'Prioritize the most important remaining work and plan to finish soon.' : 'Stay focused on the core task.'}` };
      }
    }
  };

  return {
    name: 'budget',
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
