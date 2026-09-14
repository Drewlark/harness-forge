/**
 * renderRunReport — Markdown report of a run from a JSONL journal or an event list.
 *
 * Why: autonomous runs finish while nobody is watching; the report is what a human
 * reads first. It leads with the metric vector (status, cost, tokens, cache hit rate,
 * duration — research/08 §6 step 5), then a timeline of the decisions that change
 * trust in the outcome (compactions, verifier failures, stuck recoveries, denials,
 * checkpoints, subagents, budget warnings — "read what agents omit", §6 step 6), tool
 * usage, the final answer, and an "Attention needed" list that surfaces blocked /
 * unverified / stuck / crashed runs instead of burying them (docs/ARCHITECTURE.md
 * invariant 7: degradation is visible).
 *
 * Outer-loop runs (custom `episode.start` / `episode.end` / `outer-loop.end` events from
 * src/autonomy/outer-loop.ts) get an episodes table and loop-level status.
 * Journals are read with the same torn-line tolerance as `loadJournal`.
 */
import type { AgentEvent, RunResult } from '../core/types.ts';
import { metricsFromEvents, type SessionMetrics } from './metrics.ts';
import { agentDepth, cacheHitRate, firstLine, fmtMs, fmtPct, fmtTokens, fmtUsd, mdTable, oneLine, readEvents, safeJson } from './util.ts';

export interface RunReportOptions {
  title?: string;
  /** Max timeline entries (the rest are summarized). Default 80. */
  maxTimeline?: number;
  /** Max characters of the final answer. Default 4000. */
  finalAnswerChars?: number;
}

type Custom = Extract<AgentEvent, { type: 'custom' }>;

export function renderRunReport(source: string | readonly AgentEvent[], opts: RunReportOptions = {}): string {
  const events = readEvents(source);
  const out: string[] = [];
  out.push(`# ${opts.title ?? 'Run report'}`, '');
  if (!events.length) {
    out.push('_No events recorded._', '');
    return out.join('\n');
  }

  const metrics = metricsFromEvents(events);
  const results = new Map<string, RunResult>();
  for (const e of events) if (e.type === 'session.end' && e.result) results.set(e.sessionId, e.result);
  const t0 = events.find((e) => typeof e.ts === 'number')?.ts ?? 0;
  const roots = metrics.sessions.filter((s) => s.agentPath.length <= 1 && s.sessionId !== 'outer-loop');
  const subagents = metrics.sessions.filter((s) => s.agentPath.length > 1);
  const outerEvents = events.filter((e): e is Custom => e.type === 'custom' && (e.sessionId === 'outer-loop' || e.name.startsWith('episode.') || e.name === 'outer-loop.end'));
  const outerEnd = [...outerEvents].reverse().find((e) => e.name === 'outer-loop.end');
  const isOuter = outerEvents.length > 0;
  const lastRoot = roots[roots.length - 1];
  const lastResult = lastRoot ? results.get(lastRoot.sessionId) : undefined;
  const totals = metrics.totals;

  // Header line
  const agentName = lastRoot?.agentPath[0] ?? 'agent';
  const models = [...new Set(metrics.sessions.flatMap((s) => s.models))];
  out.push(
    [
      isOuter ? `Outer loop · ${roots.length} episode session${roots.length === 1 ? '' : 's'}` : `Agent \`${agentName}\` · session \`${lastRoot?.sessionId ?? '?'}\``,
      models.length ? `model${models.length > 1 ? 's' : ''} ${models.map((m) => `\`${m}\``).join(', ')}` : '',
      t0 ? `started ${new Date(t0).toISOString()}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    '',
  );

  // ----- Summary -----
  out.push('## Summary', '');
  const outerData = (outerEnd?.data ?? {}) as { status?: string; episodes?: number; costUsd?: number };
  const status = isOuter ? (outerData.status ?? (lastResult ? `running (last session ${lastResult.status})` : 'incomplete')) : (lastResult?.status ?? 'incomplete (no session.end)');
  const reason = isOuter ? undefined : lastResult?.reason;
  const toolErrors = totals.toolErrors;
  const rows: Array<[string, string]> = [
    ['Status', `**${status}**`],
    ...(reason ? ([['Reason', oneLine(reason, 300)]] as Array<[string, string]>) : []),
    ...(isOuter ? ([['Episodes', String(outerData.episodes ?? outerEvents.filter((e) => e.name === 'episode.end').length)]] as Array<[string, string]>) : []),
    ['Turns', String(isOuter ? roots.reduce((a, s) => a + s.turns, 0) : (lastResult?.turns ?? lastRoot?.turns ?? 0))],
    ['Epochs', String(isOuter ? roots.reduce((a, s) => a + s.epochs, 0) : (lastResult?.epochs ?? lastRoot?.epochs ?? 1))],
    ['Cost', fmtUsd(isOuter && outerData.costUsd !== undefined ? outerData.costUsd : totals.costUsd)],
    ['Tokens', `in ${fmtTokens(totals.tokens.input)} · out ${fmtTokens(totals.tokens.output)} · cache read ${fmtTokens(totals.tokens.cacheRead)} · cache write ${fmtTokens(totals.tokens.cacheWrite)}`],
    ['Cache hit rate', fmtPct(totals.cacheHitRate, 1)],
    ['Duration', fmtMs(isOuter || roots.length !== 1 ? totals.durationMs : (lastResult?.durationMs ?? totals.durationMs))],
    ['Model calls', String(totals.modelCalls)],
    ['Tool calls', `${totals.toolCalls}${toolErrors || totals.denials ? ` (${toolErrors} error${toolErrors === 1 ? '' : 's'}, ${totals.denials} denied)` : ''}`],
    ...(subagents.length ? ([['Subagents', String(subagents.length)]] as Array<[string, string]>) : []),
    ...(totals.compactions ? ([['Compactions', String(totals.compactions)]] as Array<[string, string]>) : []),
  ];
  out.push(mdTable(['Metric', 'Value'], rows), '');

  if (isOuter) {
    const starts = new Map<number, Custom>();
    for (const e of outerEvents) if (e.name === 'episode.start') starts.set(Number((e.data as any)?.episode), e);
    const ends = outerEvents.filter((e) => e.name === 'episode.end');
    if (ends.length || starts.size) {
      out.push('### Episodes', '');
      const epRows = [...new Set([...starts.keys(), ...ends.map((e) => Number((e.data as any)?.episode))])]
        .sort((a, b) => a - b)
        .map((n) => {
          const st = starts.get(n);
          const en = ends.find((e) => Number((e.data as any)?.episode) === n);
          const d = (en?.data ?? {}) as { outcome?: string; status?: string; costUsd?: number };
          const task = (st?.data as any)?.task;
          return [n, task?.title ?? '(objective)', d.outcome ?? 'running', d.status ?? '—', en ? fmtUsd(d.costUsd) : '—', st && en ? fmtMs(en.ts - st.ts) : '—'];
        });
      out.push(mdTable(['#', 'Task', 'Outcome', 'Status', 'Cost', 'Duration'], epRows), '');
    }
  } else if (roots.length > 1) {
    out.push('### Sessions', '');
    out.push(
      mdTable(
        ['Session', 'Status', 'Turns', 'Cost', 'Duration'],
        roots.map((s) => [s.sessionId, s.status ?? 'incomplete', s.turns, fmtUsd(s.costUsd), fmtMs(s.durationMs)]),
      ),
      '',
    );
  }

  // ----- Timeline -----
  const timeline = buildTimeline(events, t0);
  out.push('## Timeline', '');
  const max = opts.maxTimeline ?? 80;
  if (!timeline.length) out.push('_No notable events._');
  for (const item of timeline.slice(0, max)) out.push(`- \`${item.at}\` ${item.depth ? `↳ \`${item.agent}\` ` : ''}${item.text}`);
  if (timeline.length > max) out.push(`- … ${timeline.length - max} more events`);
  out.push('');

  // ----- Tool usage -----
  out.push('## Tool usage', '');
  const tools = Object.entries(totals.toolsByName).sort(([, a], [, b]) => b.calls - a.calls);
  if (!tools.length) out.push('_No tool calls._');
  else out.push(mdTable(['Tool', 'Calls', 'Errors', 'Denied', 'Avg', 'p95'], tools.map(([name, t]) => [`\`${name}\``, t.calls, t.errors, t.denied, fmtMs(t.avgMs), fmtMs(t.p95Ms)])));
  out.push('');

  // ----- Final answer -----
  out.push('## Final answer', '');
  const finalText = lastResult?.finalText?.trim();
  if (!finalText) out.push('_No final answer._');
  else {
    const limit = opts.finalAnswerChars ?? 4000;
    const clipped = finalText.length > limit ? `${finalText.slice(0, limit)}\n…(${finalText.length - limit} more chars)` : finalText;
    out.push(clipped.split('\n').map((l) => `> ${l}`).join('\n'));
  }
  out.push('');

  // ----- Attention needed -----
  out.push('## Attention needed', '');
  const attention = buildAttention(events, metrics.sessions, results, isOuter, outerEvents, outerEnd);
  if (!attention.length) out.push('Nothing flagged.');
  else out.push(...attention.map((a) => `- ${a}`));
  out.push('');
  return out.join('\n');
}

interface TimelineItem {
  at: string;
  agent: string;
  depth: number;
  text: string;
}

function rel(ts: number, t0: number): string {
  return `+${fmtMs(ts - t0)}`;
}

function buildTimeline(events: AgentEvent[], t0: number): TimelineItem[] {
  const items: TimelineItem[] = [];
  const hasGateEvents = events.some((e) => e.type === 'custom' && e.name === 'stop-gate');
  const push = (e: AgentEvent, text: string) => items.push({ at: rel(e.ts, t0), agent: e.agentPath?.[e.agentPath.length - 1] ?? '', depth: agentDepth(e), text });
  for (const e of events) {
    switch (e.type) {
      case 'session.start':
        if (agentDepth(e) > 0) push(e, `**subagent started** (\`${e.sessionId}\`)`);
        break;
      case 'session.end':
        if (agentDepth(e) > 0 && e.result) push(e, `**subagent finished**: ${e.result.status} · ${e.result.turns} turns · ${fmtUsd(e.result.usage?.costUsd)}`);
        break;
      case 'compact':
        push(e, `**compaction** → epoch ${e.epoch}: ${fmtTokens(e.tokensBefore)} → ${fmtTokens(e.tokensAfter)} tokens (${oneLine(e.reason, 100)})`);
        break;
      case 'tool.end':
        if (e.denied) {
          const content = typeof e.result?.content === 'string' ? e.result.content : safeJson(e.result?.content);
          push(e, `**denied** \`${e.call.name}\` ${oneLine(safeJson(e.call.input), 80)}: ${firstLine(content.replace(/^Permission denied for [^:]+:\s*/, ''), 160)}`);
        }
        break;
      case 'model.response':
        if (e.stopReason === 'refusal' || e.stopReason === 'max_tokens') push(e, `**model ${e.stopReason}** (turn ${e.turn})`);
        break;
      case 'hook': {
        const o = e.outcome ?? {};
        const budget = /budget/i.test(e.hook ?? '');
        if (o.stopSession) push(e, `**stop requested** by \`${e.hook}\`${o.stopSession.status ? ` [${o.stopSession.status}]` : ''}: ${firstLine(o.stopSession.reason, 200)}`);
        else if (o.decision === 'block') {
          if (e.event === 'stop' && hasGateEvents && e.hook === 'stop-gate') break;
          push(e, `**${e.event === 'stop' ? 'stop refused' : 'blocked'}** by \`${e.hook}\` (${e.event}): ${firstLine(o.reason ?? '', 200)}`);
        } else if (o.decision === 'deny' && e.event !== 'tool.call' && e.event !== 'permission.request') push(e, `**denied** by \`${e.hook}\` (${e.event}): ${firstLine(o.reason ?? '', 200)}`);
        else if (o.decision === 'defer') push(e, `**deferred** by \`${e.hook}\`: ${firstLine(o.reason ?? '', 200)}`);
        else if (budget && o.addContext) push(e, `**budget**: ${firstLine(o.addContext, 200)}`);
        break;
      }
      case 'custom': {
        const d = (e.data ?? {}) as Record<string, any>;
        switch (e.name) {
          case 'stop-gate': {
            const res = Array.isArray(d.results) ? d.results : [];
            const failed = res.filter((r: any) => !r?.pass);
            if (failed.length) push(e, `**verifier failures** (attempt ${Number(d.blocks ?? 0) + 1}): ${failed.map((f: any) => `\`${f.name}\` — ${firstLine(f.feedback ?? '', 120)}`).join('; ')}`);
            else push(e, `**verification passed**: ${res.map((r: any) => `\`${r?.name}\``).join(', ')}`);
            break;
          }
          case 'stuck':
            push(e, `**stuck** ${d.signal ?? ''} → ${d.step ?? 'recovery'}${d.level ? ` (level ${d.level})` : ''}: ${oneLine(d.detail ?? '', 160)}`);
            break;
          case 'checkpoint':
            push(e, `**checkpoint** \`${String(d.sha ?? d.id ?? '').slice(0, 10)}\` ${oneLine(d.label ?? '', 100)}`);
            break;
          case 'notify':
            push(e, `**notify** [${d.level ?? 'info'}] ${oneLine(d.message ?? '', 200)}`);
            break;
          case 'loop-judge':
            if (d.loop) push(e, `**loop judge**: loop suspected (confidence ${d.confidence ?? '?'}) ${oneLine(d.pattern ?? '', 120)}`);
            break;
          case 'degraded':
            push(e, `**degraded** ${oneLine(safeJson(d), 160)}`);
            break;
          case 'episode.start':
            push(e, `**episode ${d.episode ?? '?'} started**${d.task?.title ? `: ${oneLine(d.task.title, 120)}` : ''}`);
            break;
          case 'episode.end':
            push(e, `**episode ${d.episode ?? '?'} ${d.outcome ?? 'ended'}** (${d.status ?? '?'}, ${fmtUsd(d.costUsd)})`);
            break;
          case 'outer-loop.end':
            push(e, `**outer loop ${d.status ?? 'ended'}** after ${d.episodes ?? '?'} episodes (${fmtUsd(d.costUsd)})`);
            break;
        }
        break;
      }
      case 'log':
        if (e.level === 'error' || e.level === 'warn') push(e, `**${e.level}** ${oneLine(e.message, 200)}`);
        break;
    }
  }
  return items;
}

function buildAttention(
  events: AgentEvent[],
  sessions: SessionMetrics[],
  results: Map<string, RunResult>,
  isOuter: boolean,
  outerEvents: Custom[],
  outerEnd: Custom | undefined,
): string[] {
  const notes: string[] = [];
  const label = (s: SessionMetrics) => (s.agentPath.length > 1 ? `subagent \`${s.agentPath.join(' › ')}\`` : `session \`${s.sessionId}\``);
  const lastGate = new Map<string, any[]>();
  const stuckSignals = new Map<string, string[]>();
  for (const e of events) {
    if (e.type !== 'custom') continue;
    const d = (e.data ?? {}) as Record<string, any>;
    if (e.name === 'stop-gate' && Array.isArray(d.results)) lastGate.set(e.sessionId, d.results);
    if (e.name === 'stuck') stuckSignals.set(e.sessionId, [...(stuckSignals.get(e.sessionId) ?? []), String(d.signal ?? '?')]);
  }

  if (isOuter) {
    const d = (outerEnd?.data ?? {}) as { status?: string };
    if (!outerEnd) notes.push('Outer loop has no `outer-loop.end` event (crashed or still running).');
    else if (d.status !== 'complete') notes.push(`Outer loop ended with **${d.status}**.`);
    for (const e of outerEvents) {
      const ed = (e.data ?? {}) as { outcome?: string; episode?: number };
      if (e.name === 'episode.end' && (ed.outcome === 'parked' || ed.outcome === 'rolled-back')) notes.push(`Episode ${ed.episode} was **${ed.outcome}**.`);
    }
  }

  for (const s of sessions) {
    if (s.sessionId === 'outer-loop') continue;
    const r = results.get(s.sessionId);
    if (!r) {
      notes.push(`${label(s)} has no \`session.end\` (crashed, killed, or still running).`);
      continue;
    }
    if (r.status !== 'completed') {
      const why = r.error?.message ?? r.reason ?? '';
      notes.push(`${label(s)} ended **${r.status}**${why ? `: ${firstLine(why, 240)}` : ''}`);
      if (r.status === 'unverified' || lastGate.has(s.sessionId)) {
        for (const f of (lastGate.get(s.sessionId) ?? []).filter((x) => !x?.pass)) notes.push(`  - verifier \`${f.name}\` still failing: ${firstLine(f.feedback ?? '', 200)}`);
      }
    } else if ((lastGate.get(s.sessionId) ?? []).some((x) => !x?.pass)) {
      notes.push(`${label(s)} completed but its last verification had failures.`);
    }
    const stuck = stuckSignals.get(s.sessionId);
    if (stuck?.length) notes.push(`${label(s)}: ${stuck.length} stuck detection${stuck.length === 1 ? '' : 's'} (${[...new Set(stuck)].join(', ')}).`);
    if (s.denials) {
      const names = Object.entries(s.toolsByName)
        .filter(([, t]) => t.denied)
        .map(([n, t]) => `\`${n}\`×${t.denied}`);
      notes.push(`${label(s)}: ${s.denials} tool call${s.denials === 1 ? '' : 's'} denied (${names.join(', ')}).`);
    }
    const executed = s.toolCalls - s.denials;
    if (executed >= 5 && s.toolErrorRate >= 0.3) notes.push(`${label(s)}: high tool error rate ${fmtPct(s.toolErrorRate)} (${s.toolErrors}/${executed}).`);
    if (s.errors) notes.push(`${label(s)}: ${s.errors} error log${s.errors === 1 ? '' : 's'}.`);
    if (s.degraded) notes.push(`${label(s)}: ${s.degraded} degraded event${s.degraded === 1 ? '' : 's'} (truncation, unknown model, repairs…).`);
    if (s.modelCalls >= 5 && s.tokens.cacheRead + s.tokens.cacheWrite > 0 && cacheHitRate({ inputTokens: s.tokens.input, cacheReadTokens: s.tokens.cacheRead, cacheWriteTokens: s.tokens.cacheWrite }) < 0.5) {
      notes.push(`${label(s)}: low cache hit rate ${fmtPct(s.cacheHitRate)} — check for prefix changes (model switches, edited history).`);
    }
  }
  return notes;
}
