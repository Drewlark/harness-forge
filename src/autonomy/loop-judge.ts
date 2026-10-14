/**
 * LLM loop judge — catches semantic loops that exact-match detectors miss
 * (varying wording, topical "meltdowns"). Modeled on Gemini CLI's
 * loopDetectionService: activates after N turns, looks at a window of recent
 * actions, re-checks on an adaptive interval, and acts only above a confidence
 * threshold. Cheap model recommended.
 */
import { extractJson } from '../core/schema.ts';
import type { HarnessPlugin, Message, ModelProvider, SessionHandle } from '../core/types.ts';
import { stableStringify, textOf } from '../core/util.ts';
import { LOOP_JUDGE } from '../prompts/library.ts';

export interface LoopJudgeOptions {
  provider: ModelProvider;
  model: string;
  afterTurns?: number; // default 30
  windowTurns?: number; // default 20
  minInterval?: number; // default 5
  maxInterval?: number; // default 15
  threshold?: number; // default 0.9
  /** After this many confirmed loops, request a context reset. Default 2. */
  resetAfter?: number;
}

export function renderRecentActions(messages: readonly Message[], windowTurns: number): string {
  const lines: string[] = [];
  let turns = 0;
  for (let i = messages.length - 1; i >= 0 && turns < windowTurns; i--) {
    const m = messages[i];
    if (m.role !== 'assistant') continue;
    turns++;
    const text = textOf(m.content).slice(0, 200);
    const calls = m.content.filter((p) => p.type === 'tool_call').map((p) => (p.type === 'tool_call' ? `${p.name}(${stableStringify(p.input).slice(0, 240)})` : ''));
    const next = messages[i + 1];
    const results = next?.content.filter((p) => p.type === 'tool_result').map((p) => (p.type === 'tool_result' ? `${p.isError ? 'ERR ' : ''}${String(typeof p.content === 'string' ? p.content : '[content]').slice(0, 160).replace(/\s+/g, ' ')}` : '')) ?? [];
    lines.unshift(`#${turns} ${text ? `say: ${text.replace(/\s+/g, ' ')} | ` : ''}${calls.map((c, k) => `${c} -> ${results[k] ?? ''}`).join(' ; ')}`);
  }
  return lines.join('\n');
}

export function loopJudge(opts: LoopJudgeOptions): HarnessPlugin {
  const after = opts.afterTurns ?? 30;
  const windowTurns = opts.windowTurns ?? 20;
  const minI = opts.minInterval ?? 5;
  const maxI = opts.maxInterval ?? 15;
  const threshold = opts.threshold ?? 0.9;
  // Per session: turn numbers restart in each session (e.g. outer-loop episodes reusing this plugin).
  const perSession = new WeakMap<SessionHandle, { nextCheck: number; confirmed: number }>();
  const stateOf = (session: SessionHandle) => {
    let s = perSession.get(session);
    if (!s) perSession.set(session, (s = { nextCheck: after, confirmed: 0 }));
    return s;
  };

  async function judge(session: SessionHandle) {
    const trace = renderRecentActions(session.messages(), windowTurns);
    const res = await session.generate({
      model: opts.model,
      system: [{ text: LOOP_JUDGE.text }],
      messages: [{ role: 'user', content: [{ type: 'text', text: `Recent agent actions (oldest first):\n${trace}` }] }],
      tools: [],
      maxTokens: 500,
    }, { purpose: 'loop-judge', provider: opts.provider });
    return extractJson(textOf(res.content)) as { loop: boolean; confidence: number; pattern?: string; advice?: string };
  }

  return {
    name: 'loop-judge',
    hooks: [
      {
        event: 'turn.end',
        name: 'loop-judge',
        priority: 870,
        handler: async ({ payload, session }) => {
          const s = stateOf(session);
          if (payload.turn < s.nextCheck) return;
          let v: { loop: boolean; confidence: number; pattern?: string; advice?: string };
          try {
            v = await judge(session);
          } catch {
            s.nextCheck = payload.turn + maxI;
            return;
          }
          // Adaptive interval: suspicious → check sooner.
          s.nextCheck = payload.turn + Math.round(maxI - (maxI - minI) * Math.min(1, Math.max(0, v.confidence ?? 0)));
          session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'loop-judge', data: v });
          if (!v.loop || (v.confidence ?? 0) < threshold) return;
          s.confirmed++;
          if (s.confirmed >= (opts.resetAfter ?? 2)) {
            s.confirmed = 0;
            session.requestContextReset(`loop-judge: ${v.pattern ?? 'semantic loop'}`);
          }
          return { addContext: `An independent monitor believes you are stuck in a loop (${v.pattern ?? 'repetitive actions without progress'}). ${v.advice ?? 'Step back and try a materially different approach.'}` };
        },
      },
    ],
  };
}
