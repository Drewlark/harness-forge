/**
 * Trajectory export — ordered, per-step records derived from the AgentEvent stream.
 *
 * Why: spans suit latency/debugging, but graders, failure classifiers, cost meters and
 * harness optimizers need an ordered transcript ("one trajectory schema for
 * everything", research/08 §8.1; Meta-Harness proposers do far better with full traces
 * than scores, §7.2). Two shapes:
 *
 *  - `exportTrajectory(events)` → neutral `harness-forge.trajectory/v1`: input steps
 *    (prompt, steers, harness feedback), model steps (tool calls + usage/cost/latency
 *    per call), observation steps (tool results with error/denied/duration) and event
 *    steps (compaction, stuck, stop-gate, checkpoint, hook decisions). Assistant text
 *    and thinking are OMITTED by default (content capture is opt-in, as in the OTel
 *    GenAI conventions); set `includeText` / `includeThinking`.
 *  - `exportATIF(events)` → Harbor ATIF v1.8 as summarized in research/03 §6.3:
 *    `schema_version`, `session_id`, `agent{name, version, model_name}`, `steps[]` with
 *    1-based `step_id`, ISO `timestamp`, `source` user|agent|system, `message`,
 *    `reasoning_content`, `tool_calls[{tool_call_id, function_name, arguments}]`,
 *    `observation{results[{source_call_id, content}]}`, `metrics{prompt_tokens,
 *    completion_tokens, cached_tokens, cost_usd}`, and `final_metrics`. Observations are
 *    attached to the agent step that issued the calls. prompt_tokens includes cached
 *    tokens; cached_tokens = cache reads. Fields not in that summary (e.g.
 *    final_metrics.total_* names, `extra`) follow the Harbor RFC naming as best-effort —
 *    validate against Harbor's schema before relying on strict ingestion.
 *
 * Both default to the root session (first depth-0 session); pass `sessionId` for
 * another one. Thinking/text come from `message` events, usage from `model.response`.
 */
import type { AgentEvent, ContentPart, Message, MessageKind, RunResult, StopReason, ToolCallPart, Usage } from '../core/types.ts';
import { safeJson } from './util.ts';

export interface TrajectoryOptions {
  /** Session to export. Default: first root (depth 0) session in the stream. */
  sessionId?: string;
  /** Include assistant text on model steps. Default false. */
  includeText?: boolean;
  /** Include thinking text on model steps. Default false. */
  includeThinking?: boolean;
  /** Include input steps' text (prompt/steer/feedback). Default true. */
  includeInputs?: boolean;
  /** Include event steps (compaction, stuck, stop-gate, hook decisions…). Default true. */
  includeEvents?: boolean;
  /** Truncate observation content to this many chars. Default 20_000. */
  maxObservationChars?: number;
}

export type TrajectoryStep =
  | { type: 'input'; index: number; ts: number; epoch: number; source: 'user' | 'harness'; kind?: MessageKind | string; text: string }
  | {
      type: 'model';
      index: number;
      ts: number;
      epoch: number;
      turn: number;
      model: string;
      stopReason: StopReason;
      text?: string;
      thinking?: string;
      toolCalls: Array<{ id: string; name: string; input: unknown }>;
      usage: Usage;
      costUsd: number;
      latencyMs: number;
    }
  | { type: 'observation'; index: number; ts: number; callId: string; tool: string; content: string; isError: boolean; denied: boolean; durationMs: number; truncated?: boolean }
  | { type: 'event'; index: number; ts: number; name: string; data: unknown };

export interface Trajectory {
  format: 'harness-forge.trajectory/v1';
  sessionId: string;
  agentPath: string[];
  models: string[];
  startedAt?: number;
  endedAt?: number;
  result?: Pick<RunResult, 'status' | 'reason' | 'turns' | 'epochs' | 'durationMs' | 'finalText' | 'usage'>;
  steps: TrajectoryStep[];
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function pickSession(events: readonly AgentEvent[], sessionId?: string): string | undefined {
  if (sessionId) return sessionId;
  return (events.find((e) => e.type === 'session.start' && (e.agentPath?.length ?? 1) <= 1) ?? events.find((e) => (e.agentPath?.length ?? 1) <= 1 && e.sessionId !== 'outer-loop'))?.sessionId;
}

function textParts(parts: ContentPart[]): string {
  return parts
    .map((p) => (p.type === 'text' ? p.text : ''))
    .filter(Boolean)
    .join('\n');
}

export function exportTrajectory(events: readonly AgentEvent[], opts: TrajectoryOptions = {}): Trajectory {
  const id = pickSession(events, opts.sessionId);
  const own = events.filter((e) => e.sessionId === id);
  const includeInputs = opts.includeInputs ?? true;
  const includeEvents = opts.includeEvents ?? true;
  const maxObs = opts.maxObservationChars ?? 20_000;
  const steps: TrajectoryStep[] = [];
  const models = new Set<string>();
  let epoch = 0;
  let pendingModel: Extract<TrajectoryStep, { type: 'model' }> | null = null;
  let result: RunResult | undefined;
  const push = (s: DistributiveOmit<TrajectoryStep, 'index'>) => steps.push({ ...s, index: steps.length } as TrajectoryStep);

  for (const e of own) {
    switch (e.type) {
      case 'model.response': {
        models.add(e.model);
        const step = {
          type: 'model' as const,
          ts: e.ts,
          epoch,
          turn: e.turn,
          model: e.model,
          stopReason: e.stopReason,
          ...(opts.includeText && e.text ? { text: e.text } : {}),
          toolCalls: [] as Array<{ id: string; name: string; input: unknown }>,
          usage: e.usage,
          costUsd: e.costUsd,
          latencyMs: e.latencyMs,
        };
        push(step);
        pendingModel = steps[steps.length - 1] as Extract<TrajectoryStep, { type: 'model' }>;
        break;
      }
      case 'message': {
        epoch = e.epoch ?? epoch;
        const m: Message = e.message;
        if (m.role === 'assistant') {
          const calls = m.content.filter((p): p is ToolCallPart => p.type === 'tool_call').map((c) => ({ id: c.id, name: c.name, input: c.input }));
          const thinking = m.content
            .map((p) => (p.type === 'thinking' && !p.redacted ? p.text : ''))
            .filter(Boolean)
            .join('\n');
          if (pendingModel) {
            pendingModel.toolCalls = calls;
            pendingModel.epoch = epoch;
            if (opts.includeThinking && thinking) pendingModel.thinking = thinking;
            pendingModel = null;
          } else if (calls.length || includeInputs) {
            // Assistant message without a model.response (e.g. resumed history).
            push({ type: 'model', ts: e.ts, epoch, turn: 0, model: 'unknown', stopReason: calls.length ? 'tool_use' : 'end_turn', ...(opts.includeText ? { text: textParts(m.content) } : {}), toolCalls: calls, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, latencyMs: 0 });
          }
        } else if (includeInputs) {
          const text = textParts(m.content);
          if (!text) break;
          // Context appended after tool results carries its kind in meta.contextKind.
          const kind: string | undefined = m.meta?.kind === 'tool_results' ? ((m.meta.contextKind as string | undefined) ?? 'reminder') : m.meta?.kind;
          const source = kind === 'prompt' || kind === 'steer' ? 'user' : 'harness';
          push({ type: 'input', ts: e.ts, epoch, source, kind, text });
        }
        break;
      }
      case 'tool.end': {
        const raw = typeof e.result?.content === 'string' ? e.result.content : (e.result?.content ?? []).map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join('\n');
        const truncated = raw.length > maxObs;
        push({ type: 'observation', ts: e.ts, callId: e.call.id, tool: e.call.name, content: truncated ? `${raw.slice(0, maxObs)}…[truncated]` : raw, isError: !!e.result?.isError, denied: !!e.denied, durationMs: e.durationMs, ...(truncated ? { truncated } : {}) });
        break;
      }
      case 'compact':
        epoch = e.epoch;
        if (includeEvents) push({ type: 'event', ts: e.ts, name: 'compaction', data: { epoch: e.epoch, tokensBefore: e.tokensBefore, tokensAfter: e.tokensAfter, reason: e.reason } });
        break;
      case 'hook': {
        const o = e.outcome ?? {};
        if (includeEvents && (o.decision === 'deny' || o.decision === 'block' || o.decision === 'defer' || o.stopSession)) {
          push({ type: 'event', ts: e.ts, name: 'hook.decision', data: { hook: e.hook, event: e.event, decision: o.stopSession ? 'stop' : o.decision, reason: o.stopSession?.reason ?? o.reason, status: o.stopSession?.status } });
        }
        break;
      }
      case 'custom':
        if (includeEvents && e.name !== 'side-call') push({ type: 'event', ts: e.ts, name: e.name, data: e.data });
        break;
      case 'session.end':
        result = e.result;
        break;
    }
  }

  const first = own[0];
  return {
    format: 'harness-forge.trajectory/v1',
    sessionId: id ?? '',
    agentPath: first?.agentPath ?? [],
    models: [...models],
    startedAt: first?.ts,
    endedAt: own[own.length - 1]?.ts,
    ...(result
      ? { result: { status: result.status, reason: result.reason, turns: result.turns, epochs: result.epochs, durationMs: result.durationMs, finalText: result.finalText, usage: result.usage } }
      : {}),
    steps,
  };
}

// ---------------------------------------------------------------------------
// ATIF v1.8
// ---------------------------------------------------------------------------

export interface AtifToolCall {
  tool_call_id: string;
  function_name: string;
  arguments: Record<string, unknown>;
}

export interface AtifStep {
  step_id: number;
  timestamp: string;
  source: 'user' | 'agent' | 'system';
  model_name?: string;
  message: string;
  reasoning_content?: string;
  tool_calls?: AtifToolCall[];
  observation?: { results: Array<{ source_call_id: string; content: string }> };
  metrics?: { prompt_tokens: number; completion_tokens: number; cached_tokens: number; cost_usd: number };
  extra?: Record<string, unknown>;
}

export interface AtifTrajectory {
  schema_version: 'ATIF-v1.8';
  session_id: string;
  agent: { name: string; version: string; model_name: string };
  steps: AtifStep[];
  final_metrics: { total_prompt_tokens: number; total_completion_tokens: number; total_cached_tokens: number; total_cost_usd: number; total_steps: number; extra?: Record<string, unknown> };
}

export interface AtifOptions {
  sessionId?: string;
  agentName?: string;
  agentVersion?: string;
  /** Include reasoning_content from thinking blocks. Default false. */
  includeThinking?: boolean;
  /** Include harness reminders/feedback as `system` steps. Default true. */
  includeSystemSteps?: boolean;
  maxObservationChars?: number;
}

export function exportATIF(events: readonly AgentEvent[], opts: AtifOptions = {}): AtifTrajectory {
  const traj = exportTrajectory(events, {
    sessionId: opts.sessionId,
    includeText: true,
    includeThinking: opts.includeThinking ?? false,
    includeInputs: true,
    includeEvents: false,
    maxObservationChars: opts.maxObservationChars,
  });
  const steps: AtifStep[] = [];
  const byCall = new Map<string, AtifStep>();
  const totals = { prompt: 0, completion: 0, cached: 0, cost: 0 };
  const iso = (ts: number) => new Date(ts).toISOString();

  for (const s of traj.steps) {
    if (s.type === 'input') {
      if (s.source === 'harness' && opts.includeSystemSteps === false) continue;
      steps.push({ step_id: steps.length + 1, timestamp: iso(s.ts), source: s.source === 'user' ? 'user' : 'system', message: s.text, ...(s.kind ? { extra: { kind: s.kind } } : {}) });
    } else if (s.type === 'model') {
      const prompt = (s.usage.inputTokens ?? 0) + (s.usage.cacheReadTokens ?? 0) + (s.usage.cacheWriteTokens ?? 0);
      totals.prompt += prompt;
      totals.completion += s.usage.outputTokens ?? 0;
      totals.cached += s.usage.cacheReadTokens ?? 0;
      totals.cost += s.costUsd ?? 0;
      const step: AtifStep = {
        step_id: steps.length + 1,
        timestamp: iso(s.ts),
        source: 'agent',
        model_name: s.model,
        message: s.text ?? '',
        ...(s.thinking ? { reasoning_content: s.thinking } : {}),
        ...(s.toolCalls.length
          ? {
              tool_calls: s.toolCalls.map((c) => ({
                tool_call_id: c.id,
                function_name: c.name,
                arguments: c.input && typeof c.input === 'object' && !Array.isArray(c.input) ? (c.input as Record<string, unknown>) : { value: c.input },
              })),
            }
          : {}),
        metrics: { prompt_tokens: prompt, completion_tokens: s.usage.outputTokens ?? 0, cached_tokens: s.usage.cacheReadTokens ?? 0, cost_usd: s.costUsd ?? 0 },
        extra: { stop_reason: s.stopReason, latency_ms: s.latencyMs, turn: s.turn, epoch: s.epoch },
      };
      for (const c of s.toolCalls) byCall.set(c.id, step);
      steps.push(step);
    } else if (s.type === 'observation') {
      const owner = byCall.get(s.callId);
      const content = s.denied ? `[denied] ${s.content}` : s.isError ? `[error] ${s.content}` : s.content;
      if (owner) {
        owner.observation ??= { results: [] };
        owner.observation.results.push({ source_call_id: s.callId, content });
      } else {
        steps.push({ step_id: steps.length + 1, timestamp: iso(s.ts), source: 'system', message: '', observation: { results: [{ source_call_id: s.callId, content }] } });
      }
    }
  }

  const res = traj.result;
  return {
    schema_version: 'ATIF-v1.8',
    session_id: traj.sessionId,
    agent: { name: opts.agentName ?? traj.agentPath[traj.agentPath.length - 1] ?? 'harness-forge', version: opts.agentVersion ?? '0.1.0', model_name: traj.models[0] ?? 'unknown' },
    steps,
    final_metrics: {
      total_prompt_tokens: totals.prompt,
      total_completion_tokens: totals.completion,
      total_cached_tokens: totals.cached,
      total_cost_usd: res?.usage?.costUsd ?? totals.cost,
      total_steps: steps.length,
      ...(res ? { extra: { status: res.status, reason: res.reason, turns: res.turns, epochs: res.epochs, duration_ms: res.durationMs } } : {}),
    },
  };
}

/** Serialize a trajectory as pretty JSON (never throws). */
export function trajectoryJson(t: Trajectory | AtifTrajectory): string {
  return safeJson(t, 2);
}
