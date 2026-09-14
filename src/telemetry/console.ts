/**
 * consoleSink — compact live renderer of the AgentEvent stream for terminals.
 *
 * Why: long autonomous runs are only trustworthy if a human can skim what happened
 * ("we do not take eval scores at face value until someone … reads some transcripts",
 * research/08 §6 step 3), and framework-hidden behavior is a top complaint
 * (docs/ARCHITECTURE.md "can't see what's sent"). The renderer shows exactly the
 * decisions that matter: tool calls with ✓/✗ and duration, policy denials, stop-gate
 * blocks, compactions, stuck recoveries, budget warnings, subagents (indented by
 * depth), and a final summary with cost, tokens and cache hit rate.
 *
 * Defaults: writes to process.stderr; color when the stream is a TTY and NO_COLOR is
 * unset; assistant text is shown as a one-line preview (streamed live when
 * `verbose` or `streamText`). The sink NEVER throws — rendering errors are swallowed.
 */
import type { AgentEvent, AgentEventSink } from '../core/types.ts';
import { agentDepth, cacheHitRate, firstLine, fmtMs, fmtPct, fmtTokens, fmtUsd, oneLine, safeJson } from './util.ts';

export interface ConsoleSinkOptions {
  /** Show tool starts, result previews, model stats per call, info/debug logs, side calls. Default false. */
  verbose?: boolean;
  /** ANSI colors. Default: stream is a TTY and NO_COLOR is not set. */
  color?: boolean;
  /** Output stream. Default process.stderr. */
  stream?: { write(chunk: string): unknown; isTTY?: boolean };
  /** Stream assistant text deltas live. Default = verbose. */
  streamText?: boolean;
  /** Max characters of serialized tool arguments. Default 80 (240 when verbose). */
  argsChars?: number;
  /** Hide subagent events below this depth (0 = root only). Default: show all. */
  maxDepth?: number;
}

const CODES = { dim: 2, bold: 1, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, gray: 90 } as const;
type Style = keyof typeof CODES;

export function consoleSink(opts: ConsoleSinkOptions = {}): AgentEventSink {
  const stream = opts.stream ?? process.stderr;
  const color = opts.color ?? (!!stream.isTTY && !process.env.NO_COLOR);
  const verbose = opts.verbose ?? false;
  const streamText = opts.streamText ?? verbose;
  const argsChars = opts.argsChars ?? (verbose ? 240 : 80);
  const paint = (style: Style, s: string) => (color ? `[${CODES[style]}m${s}[0m` : s);
  let midLine = false;
  const streamedText = new Set<string>();

  const write = (s: string) => {
    try {
      stream.write(s);
    } catch {
      /* broken pipe etc. */
    }
  };
  const line = (e: { agentPath?: string[] }, text: string) => {
    if (midLine) {
      write('\n');
      midLine = false;
    }
    write(`${'  '.repeat(agentDepth(e))}${text}\n`);
  };

  const render = (e: AgentEvent) => {
    if (opts.maxDepth !== undefined && agentDepth(e) > opts.maxDepth) return;
    switch (e.type) {
      case 'session.start': {
        const name = e.agentPath?.[e.agentPath.length - 1] ?? 'agent';
        if (agentDepth(e) > 0) line(e, paint('magenta', `↳ subagent ${name} started`) + paint('gray', ` (${e.sessionId})`));
        else line(e, paint('bold', `▶ ${name}`) + paint('gray', ` session ${e.sessionId}`));
        break;
      }
      case 'turn.start':
        line(e, paint('gray', `── turn ${e.turn} ──`));
        break;
      case 'model.delta':
        if (!streamText) break;
        if (e.delta?.type === 'text_delta' && e.delta.text) {
          if (!midLine) write('  '.repeat(agentDepth(e)));
          write(e.delta.text.replace(/\n/g, `\n${'  '.repeat(agentDepth(e))}`));
          midLine = !e.delta.text.endsWith('\n');
          streamedText.add(e.sessionId);
        } else if (e.delta?.type === 'thinking_delta' && verbose && e.delta.text) {
          if (!midLine) write('  '.repeat(agentDepth(e)));
          write(paint('dim', e.delta.text));
          midLine = !e.delta.text.endsWith('\n');
        }
        break;
      case 'model.response': {
        const streamed = streamedText.delete(e.sessionId);
        if (e.text && !streamed) line(e, `${paint('cyan', '›')} ${verbose ? e.text.trim() : oneLine(e.text, 160)}`);
        if (verbose) {
          const u = e.usage ?? { inputTokens: 0, outputTokens: 0 };
          line(
            e,
            paint(
              'gray',
              `  ${e.model} ${fmtMs(e.latencyMs)} in=${fmtTokens(u.inputTokens)} out=${fmtTokens(u.outputTokens)} cache=${fmtPct(cacheHitRate(u))} ${fmtUsd(e.costUsd)} stop=${e.stopReason}`,
            ),
          );
        } else if (e.stopReason === 'max_tokens' || e.stopReason === 'refusal' || e.stopReason === 'other') {
          line(e, paint('yellow', `  ! model stop reason: ${e.stopReason}`));
        }
        break;
      }
      case 'tool.start':
        if (verbose) line(e, paint('gray', `… ${e.call?.name} ${oneLine(safeJson(e.call?.input), argsChars)}`));
        break;
      case 'tool.end': {
        const args = oneLine(safeJson(e.call?.input), argsChars);
        const name = e.call?.name ?? '?';
        const dur = paint('gray', fmtMs(e.durationMs));
        const content = typeof e.result?.content === 'string' ? e.result.content : safeJson(e.result?.content);
        if (e.denied) line(e, `${paint('yellow', '⊘')} ${name} ${paint('gray', args)} ${paint('yellow', `denied: ${firstLine(content.replace(/^Permission denied for [^:]+:\s*/, ''), 140)}`)}`);
        else if (e.result?.isError) line(e, `${paint('red', '✗')} ${name} ${paint('gray', args)} ${dur} ${paint('red', firstLine(content, 140))}`);
        else {
          line(e, `${paint('green', '✓')} ${name} ${paint('gray', args)} ${dur}`);
          if (verbose && content.trim()) line(e, paint('dim', `    ${oneLine(content, 200)}`));
        }
        break;
      }
      case 'hook': {
        const o = e.outcome ?? {};
        const isBudget = /budget/i.test(e.hook ?? '') || e.event === 'budget.warning' || e.event === 'budget.exceeded';
        if (o.stopSession) line(e, paint('red', `■ stop requested by ${e.hook}: ${firstLine(o.stopSession.reason, 160)}${o.stopSession.status ? ` [${o.stopSession.status}]` : ''}`));
        else if (o.decision === 'block') {
          const what = e.event === 'stop' ? 'refused stop' : e.event === 'tool.result' ? 'blocked result' : `blocked ${e.event}`;
          line(e, paint('yellow', `⛔ ${e.hook} ${what}: ${firstLine(o.reason ?? '', 160)}`));
        } else if (o.decision === 'deny' && e.event !== 'tool.call' && e.event !== 'permission.request') {
          line(e, paint('yellow', `⛔ ${e.hook} denied ${e.event}: ${firstLine(o.reason ?? '', 160)}`));
        } else if (isBudget && o.addContext) line(e, paint('yellow', `$ ${firstLine(o.addContext, 160)}`));
        else if (e.event === 'degraded') line(e, paint('yellow', `! degraded (${e.hook})`));
        else if (verbose && (o.decision || o.addContext)) line(e, paint('gray', `  hook ${e.hook} on ${e.event}: ${o.decision ?? ''} ${oneLine(o.reason ?? o.addContext ?? '', 120)}`));
        break;
      }
      case 'compact':
        line(e, paint('blue', `⟳ new epoch ${e.epoch}: ${fmtTokens(e.tokensBefore)} → ${fmtTokens(e.tokensAfter)} tokens (${oneLine(e.reason, 80)})`));
        break;
      case 'custom':
        renderCustom(e);
        break;
      case 'log':
        if (e.level === 'error') line(e, paint('red', `✗ ${oneLine(e.message, 200)}`));
        else if (e.level === 'warn') line(e, paint('yellow', `! ${oneLine(e.message, 200)}`));
        else if (verbose) line(e, paint('gray', `  ${e.level}: ${oneLine(e.message, 200)}`));
        break;
      case 'session.end': {
        const r = e.result;
        if (!r) break;
        const ok = r.status === 'completed';
        const u = r.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 };
        const head = agentDepth(e) > 0 ? `↲ subagent ${e.agentPath?.[e.agentPath.length - 1]} ${r.status}` : `■ ${r.status}`;
        const stats = [
          `${r.turns} turn${r.turns === 1 ? '' : 's'}`,
          r.epochs > 1 ? `${r.epochs} epochs` : '',
          fmtMs(r.durationMs),
          fmtUsd(u.costUsd),
          `in ${fmtTokens(u.inputTokens)} out ${fmtTokens(u.outputTokens)}`,
          (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0) > 0 ? `cache ${fmtPct(cacheHitRate(u))} (read ${fmtTokens(u.cacheReadTokens)} write ${fmtTokens(u.cacheWriteTokens)})` : 'cache 0%',
          `${u.toolCalls} tool call${u.toolCalls === 1 ? '' : 's'}`,
        ].filter(Boolean);
        line(e, `${paint(ok ? 'green' : 'red', paint('bold', head))} ${paint('gray', stats.join(' · '))}`);
        if (r.reason && !ok) line(e, paint('gray', `  reason: ${firstLine(r.reason, 200)}`));
        break;
      }
      default:
        break;
    }
  };

  const renderCustom = (e: Extract<AgentEvent, { type: 'custom' }>) => {
    const d = (e.data ?? {}) as Record<string, any>;
    switch (e.name) {
      case 'stuck':
        line(e, paint('yellow', `! stuck: ${d.signal ?? '?'} → ${d.step ?? 'recovery'}${d.level ? ` (level ${d.level})` : ''} ${oneLine(d.detail ?? '', 120)}`));
        break;
      case 'stop-gate': {
        const results = Array.isArray(d.results) ? d.results : [];
        const parts = results.map((r: any) => `${r?.pass ? paint('green', '✓') : paint('red', '✗')} ${r?.name}`);
        line(e, `${paint('cyan', 'verify')} ${parts.join('  ')}`);
        break;
      }
      case 'checkpoint':
        line(e, paint('blue', `⚑ checkpoint ${String(d.sha ?? d.id ?? '').slice(0, 10)} ${oneLine(d.label ?? '', 80)}`));
        break;
      case 'notify':
        line(e, paint(d.level === 'error' || d.level === 'needs_human' ? 'red' : 'yellow', `! notify [${d.level ?? 'info'}] ${oneLine(d.message ?? '', 160)}`));
        break;
      case 'loop-judge':
        if (d.loop || verbose) line(e, paint('yellow', `! loop judge: loop=${!!d.loop} confidence=${d.confidence ?? '?'} ${oneLine(d.pattern ?? '', 100)}`));
        break;
      case 'degraded':
        line(e, paint('yellow', `! degraded: ${oneLine(safeJson(d), 140)}`));
        break;
      case 'episode.start':
        line(e, paint('bold', `═══ episode ${d.episode ?? '?'}${d.task?.title ? `: ${oneLine(d.task.title, 100)}` : ''} ═══`));
        break;
      case 'episode.end':
        line(e, paint(d.outcome === 'green' || d.outcome === 'objective-complete' ? 'green' : 'yellow', `═══ episode ${d.episode ?? '?'} ${d.outcome ?? ''} (${d.status ?? ''}, ${fmtUsd(d.costUsd)}) ═══`));
        break;
      case 'outer-loop.end':
        line(e, paint(d.status === 'complete' ? 'green' : 'red', paint('bold', `■ outer loop ${d.status}: ${d.episodes ?? 0} episodes, ${fmtUsd(d.costUsd)}`)));
        break;
      case 'side-call':
        if (verbose) line(e, paint('gray', `  side call ${d.purpose ?? ''} ${d.model ?? ''} ${fmtUsd(d.costUsd)}`));
        break;
      default:
        if (verbose) line(e, paint('gray', `  [${e.name}] ${oneLine(safeJson(e.data), 140)}`));
    }
  };

  return (e: AgentEvent) => {
    try {
      render(e);
    } catch {
      /* the console sink must never throw into the loop */
    }
  };
}
