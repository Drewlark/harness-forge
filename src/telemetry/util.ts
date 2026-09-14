/**
 * Shared helpers for telemetry sinks, reports and eval analysis.
 *
 * - `cacheHitRate`: cacheRead / (input + cacheRead + cacheWrite). Our `Usage.inputTokens`
 *   excludes cached tokens (Anthropic convention), so the denominator is the full
 *   prompt size. Cache hit rate is the #1 cost lever for agents (Manus; ~100:1
 *   input:output — docs/ARCHITECTURE.md invariant 1), so every surface reports it.
 * - `readEvents`: tolerant JSONL reader for journals written by `jsonlJournal`
 *   (skips torn final lines after a crash, same rule as `loadJournal`).
 * - Formatting helpers used by the console sink and Markdown reports.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { AgentEvent, Usage } from '../core/types.ts';

/** cacheRead / (input + cacheRead + cacheWrite); 0 when no prompt tokens were recorded. */
export function cacheHitRate(u: Pick<Usage, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'> | undefined): number {
  if (!u) return 0;
  const read = u.cacheReadTokens ?? 0;
  const denom = (u.inputTokens ?? 0) + read + (u.cacheWriteTokens ?? 0);
  return denom > 0 ? read / denom : 0;
}

/** Total prompt-side tokens (uncached input + cache read + cache write). */
export function promptTokens(u: Pick<Usage, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number {
  return (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
}

/** Linear-interpolated quantile (R type 7) of an unsorted sample; NaN for an empty sample. */
export function quantile(values: readonly number[], q: number): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface LatencySummary {
  count: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
}

export function summarizeLatency(values: readonly number[]): LatencySummary {
  if (!values.length) return { count: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 };
  return {
    count: values.length,
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    p50: quantile(values, 0.5),
    p90: quantile(values, 0.9),
    p95: quantile(values, 0.95),
    p99: quantile(values, 0.99),
    max: Math.max(...values),
  };
}

export function fmtUsd(n: number | undefined): string {
  const v = n ?? 0;
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '$0';
  if (Math.abs(v) < 0.01) return `$${v.toFixed(4)}`;
  if (Math.abs(v) < 10) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(2)}`;
}

export function fmtTokens(n: number | undefined): string {
  const v = n ?? 0;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (Math.abs(v) >= 10_000) return `${Math.round(v / 1000)}k`;
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}

export function fmtPct(r: number | undefined, digits = 0): string {
  const v = r ?? 0;
  return Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : '—';
}

export function fmtMs(ms: number | undefined): string {
  const v = Math.max(0, ms ?? 0);
  if (v < 1000) return `${Math.round(v)}ms`;
  if (v < 60_000) return `${(v / 1000).toFixed(1)}s`;
  const m = Math.floor(v / 60_000);
  const s = Math.floor((v % 60_000) / 1000);
  if (m < 60) return `${m}m${String(s).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

/** Collapse whitespace and cut to `max` chars with an ellipsis. */
export function oneLine(text: unknown, max = 120): string {
  const s = (typeof text === 'string' ? text : safeJson(text)).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

export function firstLine(text: unknown, max = 160): string {
  const s = typeof text === 'string' ? text : safeJson(text);
  const line = s.split('\n').find((l) => l.trim()) ?? '';
  return oneLine(line, max);
}

/** JSON.stringify that never throws (cycles, BigInt) and renders Errors. */
export function safeJson(v: unknown, space?: number): string {
  try {
    const seen = new WeakSet<object>();
    const out = JSON.stringify(
      v,
      (_k, val) => {
        if (typeof val === 'bigint') return val.toString();
        if (val instanceof Error) return { message: val.message };
        if (val && typeof val === 'object') {
          if (seen.has(val)) return '[circular]';
          seen.add(val);
        }
        return val;
      },
      space,
    );
    return out ?? String(v);
  } catch {
    return String(v);
  }
}

/** Escape a value for a Markdown table cell. */
export function mdCell(v: unknown, max = 200): string {
  return oneLine(v ?? '', max).replace(/\|/g, '\\|');
}

export function mdTable(headers: string[], rows: unknown[][]): string {
  const head = `| ${headers.join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  return [head, sep, ...rows.map((r) => `| ${r.map((c) => mdCell(c)).join(' | ')} |`)].join('\n');
}

/** Read AgentEvents from a JSONL journal file (tolerates torn lines) or pass through an array. */
export function readEvents(source: string | readonly AgentEvent[]): AgentEvent[] {
  if (typeof source !== 'string') return [...source];
  if (!existsSync(source)) throw new Error(`journal not found: ${source}`);
  const out: AgentEvent[] = [];
  for (const line of readFileSync(source, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as AgentEvent;
      if (e && typeof e === 'object' && typeof e.type === 'string') out.push(e);
    } catch {
      /* torn final line after a crash */
    }
  }
  return out;
}

export function agentDepth(e: { agentPath?: string[] }): number {
  return Math.max(0, (e.agentPath?.length ?? 1) - 1);
}
