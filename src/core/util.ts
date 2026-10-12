import type { ContentPart, Message, ModelPricing, TextPart, ToolCallPart, ToolResult, Usage, UsageTotals } from './types.ts';

let counter = 0;
export function newId(prefix = 'id'): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function textOf(parts: ContentPart[] | undefined): string {
  if (!parts) return '';
  return parts
    .filter((p): p is TextPart => p.type === 'text')
    .map((p) => p.text)
    .join('');
}

export function toolCallsOf(parts: ContentPart[]): ToolCallPart[] {
  return parts.filter((p): p is ToolCallPart => p.type === 'tool_call');
}

export function userText(text: string, meta?: Message['meta']): Message {
  return { role: 'user', content: [{ type: 'text', text }], meta: { ts: Date.now(), ...meta } };
}

export function resultText(result: ToolResult): string {
  if (typeof result.content === 'string') return result.content;
  return result.content.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join('\n');
}

export function normalizeToolResult(r: ToolResult | string): ToolResult {
  return typeof r === 'string' ? { content: r } : r;
}

/** Rough token estimate (≈3.5 chars/token for mixed code+prose). Replace with provider counting when accuracy matters. */
export function estimateTokens(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === 'string') return Math.ceil(value.length / 3.5);
  return Math.ceil(JSON.stringify(value).length / 3.5);
}

export function estimateMessageTokens(messages: readonly Message[]): number {
  let n = 0;
  for (const m of messages) {
    for (const p of m.content) {
      switch (p.type) {
        case 'text':
          n += estimateTokens(p.text);
          break;
        case 'thinking':
          n += estimateTokens(p.text);
          break;
        case 'tool_call':
          n += estimateTokens(p.input) + 10;
          break;
        case 'tool_result':
          n += typeof p.content === 'string' ? estimateTokens(p.content) : p.content.reduce((a, c) => a + (c.type === 'text' ? estimateTokens(c.text) : 1500), 0);
          break;
        case 'image':
          n += 1500;
          break;
        case 'opaque':
          n += estimateTokens(p.data);
          break;
      }
    }
    n += 4;
  }
  return n;
}

export function emptyTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 };
}

export function addUsage(t: UsageTotals, u: Usage, costUsd: number): void {
  t.inputTokens += u.inputTokens;
  t.outputTokens += u.outputTokens;
  t.cacheReadTokens = (t.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
  t.cacheWriteTokens = (t.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  t.reasoningTokens = (t.reasoningTokens ?? 0) + (u.reasoningTokens ?? 0);
  t.costUsd += costUsd;
  t.modelCalls += 1;
}

/**
 * Default price table ($/1M tokens, Anthropic first-party rates as of 2026-10). Override via
 * AgentConfig.pricing. Lookup is by exact id, then by the longest matching prefix, so
 * 'claude-opus-5-5' never falls through to 'claude-opus-5'.
 */
export const DEFAULT_PRICING: Record<string, ModelPricing> = {
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  'claude-mythos-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  'claude-mythos-5': { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, longPrompt: { aboveTokens: 100_000, multiplier: 5 } },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
};

export function pricingFor(model: string, table: Record<string, ModelPricing> = DEFAULT_PRICING): ModelPricing | undefined {
  if (table[model]) return table[model];
  let best: [string, ModelPricing] | undefined;
  for (const entry of Object.entries(table)) if (model.startsWith(entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  return best?.[1];
}

export function costOf(model: string, u: Usage, table: Record<string, ModelPricing> = DEFAULT_PRICING): number {
  if (typeof u.costUsd === 'number' && Number.isFinite(u.costUsd)) return u.costUsd;
  const p = pricingFor(model, table);
  if (!p) return 0;
  const prompt = u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  const k = p.longPrompt && prompt > p.longPrompt.aboveTokens ? p.longPrompt.multiplier : 1;
  return (
    (k *
      (u.inputTokens * p.input +
        u.outputTokens * p.output +
        (u.cacheReadTokens ?? 0) * (p.cacheRead ?? p.input * 0.1) +
        (u.cacheWriteTokens ?? 0) * (p.cacheWrite ?? p.input * 1.25))) /
    1_000_000
  );
}

export function truncateMiddle(text: string, maxChars: number, note = 'truncated'): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  const omitted = text.length - maxChars;
  return {
    text: `${text.slice(0, head)}\n\n[... ${omitted} chars ${note} ...]\n\n${text.slice(text.length - tail)}`,
    truncated: true,
  };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error('aborted'));
      },
      { once: true },
    );
  });
}

export function stableStringify(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : val,
  );
}

/** Simple bounded-concurrency map. */
export async function pMap<T, R>(items: T[], fn: (item: T, i: number) => Promise<R>, concurrency = 8): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
