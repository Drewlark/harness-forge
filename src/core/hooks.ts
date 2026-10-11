/**
 * HookBus — ordered, composable lifecycle hooks.
 *
 * Composition semantics (documented because most frameworks leave this vague):
 *  - Handlers for an event run sequentially by ascending priority (ties: registration order).
 *  - Mutations chain: a later handler sees the payload as updated by earlier ones
 *    (updatedInput / updatedResult / updatedRequest / updatedResponse).
 *  - Terminal decisions short-circuit: `deny` and `block` stop further handlers.
 *    `allow` on tool.call also short-circuits (explicit approval).
 *  - `addContext` strings accumulate across all handlers that ran.
 *  - `stopSession` from any handler is sticky and short-circuits.
 *  - A throwing / timed-out handler is skipped when failMode='open' (default)
 *    and converted to deny/block when failMode='closed' (the default for policy hooks).
 *    The result also records it in `failedClosed`, so the session can stop on events
 *    whose decisions it does not otherwise honor (turn.start, model.request, …).
 */
import type {
  HookEventName,
  HookEvent,
  HookHandler,
  HookOutcome,
  HookPayloads,
  HookRegistration,
  SessionHandle,
} from './types.ts';

export interface HookRunResult<E extends HookEventName> {
  payload: HookPayloads[E];
  decision?: HookOutcome['decision'];
  reason?: string;
  contexts: string[];
  stopSession?: HookOutcome['stopSession'];
  /** Names of hooks that produced a non-empty outcome. */
  fired: Array<{ hook: string; outcome: HookOutcome }>;
  /** The first fail-closed hook that threw or timed out (its deny/block is also in `decision`). */
  failedClosed?: { hook: string; reason: string };
}

export function matchTool(matcher: string | RegExp | undefined, toolName: string | undefined): boolean {
  if (matcher === undefined || matcher === '*' || matcher === '') return true;
  if (toolName === undefined) return false;
  if (matcher instanceof RegExp) return matcher.test(toolName);
  if (matcher.includes('|')) return matcher.split('|').some((m) => matchTool(m.trim(), toolName));
  if (matcher.includes('*')) {
    const re = new RegExp('^' + matcher.split('*').map(escapeRe).join('.*') + '$');
    return re.test(toolName);
  }
  return matcher === toolName;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toolNameOf(payload: unknown): string | undefined {
  const p = payload as { call?: { name?: string } };
  return p?.call?.name;
}

async function withTimeout<T>(p: Promise<T> | T, ms: number | undefined, label: string): Promise<T> {
  if (!ms) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(p),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`hook "${label}" timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class HookBus {
  private regs: Array<HookRegistration<any> & { seq: number }> = [];
  private seq = 0;
  onFire?: (event: HookEventName, hook: string, outcome: HookOutcome) => void;
  onError?: (event: HookEventName, hook: string, error: unknown) => void;

  constructor(registrations: HookRegistration<any>[] = []) {
    for (const r of registrations) this.register(r);
  }

  register<E extends HookEventName>(reg: HookRegistration<E>): () => void {
    const entry = { ...reg, seq: this.seq++ };
    this.regs.push(entry);
    return () => {
      this.regs = this.regs.filter((r) => r !== entry);
    };
  }

  on<E extends HookEventName>(
    event: E,
    handler: HookHandler<E>,
    opts: Omit<HookRegistration<E>, 'event' | 'handler'> = {},
  ): () => void {
    return this.register({ event, handler, ...opts });
  }

  has(event: HookEventName): boolean {
    return this.regs.some((r) => r.event === event);
  }

  list(): ReadonlyArray<HookRegistration<any>> {
    return this.regs;
  }

  async run<E extends HookEventName>(name: E, payload: HookPayloads[E], session: SessionHandle, opts: { tiers?: Array<'policy' | 'transform' | 'observer'> } = {}): Promise<HookRunResult<E>> {
    const result: HookRunResult<E> = { payload, contexts: [], fired: [] };
    const toolName = toolNameOf(payload);
    const handlers = this.regs
      .filter((r) => r.event === name && matchTool(r.matcher, toolName) && (!opts.tiers || opts.tiers.includes(r.tier ?? 'transform')))
      .sort((a, b) => (a.priority ?? 500) - (b.priority ?? 500) || a.seq - b.seq);

    let shortCircuited = false;
    for (const reg of handlers) {
      const tier = reg.tier ?? 'transform';
      // After a terminal decision only policy hooks (which may still deny) and observers run.
      if (shortCircuited && tier === 'transform') continue;
      const hookName = reg.name ?? `${name}#${reg.seq}`;
      let outcome: HookOutcome | void;
      try {
        const event: HookEvent<E> = { name, payload: result.payload, session };
        outcome = await withTimeout(reg.handler(event), reg.timeoutMs, hookName);
      } catch (error) {
        this.onError?.(name, hookName, error);
        const failMode = reg.failMode ?? (tier === 'policy' ? 'closed' : 'open');
        if (failMode === 'closed' && tier !== 'observer') {
          const decision = name === 'tool.call' || name === 'permission.request' ? 'deny' : 'block';
          outcome = { decision, reason: `hook ${hookName} failed closed: ${(error as Error)?.message ?? error}` };
          result.failedClosed ??= { hook: hookName, reason: outcome.reason! };
        } else {
          continue;
        }
      }
      if (!outcome) continue;
      if (tier === 'observer') {
        // Observers can only add context.
        outcome = outcome.addContext ? { addContext: outcome.addContext } : undefined;
        if (!outcome) continue;
      }
      if (shortCircuited && tier === 'policy') {
        // A policy hook running after a short-circuit may only tighten (raise the decision, stop), never loosen or mutate.
        const raises = !!outcome.decision && rank(outcome.decision) > rank(result.decision);
        if (!raises && !outcome.stopSession && !outcome.addContext) continue;
        outcome = { decision: raises ? outcome.decision : undefined, reason: outcome.reason, addContext: outcome.addContext, stopSession: outcome.stopSession };
      }
      result.fired.push({ hook: hookName, outcome });
      this.onFire?.(name, hookName, outcome);

      if (outcome.updatedInput !== undefined && 'call' in (result.payload as object)) {
        const p = result.payload as HookPayloads['tool.call'];
        result.payload = { ...p, call: { ...p.call, input: outcome.updatedInput } } as HookPayloads[E];
      }
      if (outcome.updatedResult !== undefined && name === 'tool.result') {
        result.payload = { ...(result.payload as HookPayloads['tool.result']), result: outcome.updatedResult } as HookPayloads[E];
      }
      if (outcome.updatedRequest !== undefined && name === 'model.request') {
        result.payload = { ...(result.payload as HookPayloads['model.request']), request: outcome.updatedRequest } as HookPayloads[E];
      }
      if (outcome.updatedResponse !== undefined && name === 'model.response') {
        result.payload = { ...(result.payload as HookPayloads['model.response']), response: outcome.updatedResponse } as HookPayloads[E];
      }
      if (outcome.addContext) result.contexts.push(outcome.addContext);

      if (outcome.stopSession) {
        result.stopSession ??= outcome.stopSession;
        shortCircuited = true;
        continue;
      }
      if (outcome.decision && outcome.decision !== 'continue') {
        // Decisions fold by severity: deny/block > defer > ask > allow. A later hook can raise, never lower.
        if (rank(outcome.decision) > rank(result.decision)) {
          result.decision = outcome.decision;
          result.reason = outcome.reason ?? result.reason;
        }
        // deny/block/defer end the chain for transforms; an explicit allow on tool.call does too
        // (policy hooks still run and may raise it to ask/defer/deny).
        if (outcome.decision !== 'ask' && (outcome.decision !== 'allow' || name === 'tool.call')) shortCircuited = true;
      }
    }
    return result;
  }
}

const RANK: Record<string, number> = { continue: 0, allow: 1, ask: 2, defer: 3, deny: 4, block: 4 };
function rank(d: string | undefined): number {
  return d ? (RANK[d] ?? 0) : 0;
}

/** Helper for authoring typed hook registrations. */
export function hook<E extends HookEventName>(
  event: E,
  handler: HookHandler<E>,
  opts: Omit<HookRegistration<E>, 'event' | 'handler'> = {},
): HookRegistration<E> {
  return { event, handler, ...opts };
}
