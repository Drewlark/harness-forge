/**
 * Where the money went: fetches OpenRouter's record of every request made by experiment 3 runs
 * (upstream host, prompt tokens, cached prompt tokens, billed cost) and summarizes cache hit
 * rates and upstream switching per arm and model. The run records cannot answer this on their
 * own: the harness-forge arms record input tokens without the cached part, mini-swe-agent's
 * driver records them with it, and neither records which upstream served each request.
 *
 *   node bench/exp3/billing.ts fetch bench/exp3/results/main.jsonl     # resumable; appends to <results>.billing.jsonl
 *   node bench/exp3/billing.ts report bench/exp3/results/main.jsonl
 *
 * Generation ids come from the saved transcripts (harness-forge journals: model.response
 * responseId; mini-swe-agent trajectories: each message's extra.response.id). Fetching needs
 * OpenRouter credentials: OPENROUTER_API_KEY, or a proxy that adds them (then run Node with
 * NODE_USE_ENV_PROXY=1 so fetch uses it).
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { readRecords } from '../budget.ts';
import type { Run3Record } from './run.ts';

export interface Generation {
  id: string;
  runId: string;
  provider?: string;
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  costUsd?: number;
  error?: string;
}

/** OpenRouter generation ids of every request a run made, in order. */
export function generationIds(rec: Pick<Run3Record, 'arm'>, transcript: string): string[] {
  if (rec.arm === 'M') {
    const traj = JSON.parse(transcript) as { messages: { extra?: { response?: { id?: string } } }[] };
    return traj.messages.map((m) => m.extra?.response?.id).filter((x): x is string => !!x);
  }
  return transcript
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === 'model.response' && e.responseId)
    .map((e) => e.responseId as string);
}

function transcriptOf(results: string, r: Run3Record): string | undefined {
  const dir = `${results.replace(/\.jsonl$/, '')}-transcripts`;
  const file = path.join(dir, `${r.runId}${r.attempt ? `__a${r.attempt}` : ''}.${r.arm === 'M' ? 'json' : 'jsonl'}.gz`);
  return existsSync(file) ? gunzipSync(readFileSync(file)).toString('utf8') : undefined;
}

async function fetchOne(id: string, runId: string): Promise<Generation> {
  const headers: Record<string, string> = process.env.OPENROUTER_API_KEY ? { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } : {};
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`https://openrouter.ai/api/v1/generation?id=${encodeURIComponent(id)}`, { headers });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { data?: Record<string, unknown>; error?: { message?: string } };
      if (!body.data) return { id, runId, error: body.error?.message ?? `HTTP ${res.status}` };
      const d = body.data;
      return {
        id,
        runId,
        provider: d.provider_name as string,
        promptTokens: d.native_tokens_prompt as number,
        cachedTokens: (d.native_tokens_cached as number) ?? 0,
        completionTokens: d.native_tokens_completion as number,
        costUsd: d.total_cost as number,
      };
    } catch (e) {
      if (attempt >= 5) return { id, runId, error: String((e as Error).message ?? e) };
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

async function fetchAll(results: string) {
  const out = `${results.replace(/\.jsonl$/, '')}.billing.jsonl`;
  const have = new Set(readRecords<Generation>(out).filter((g) => !g.error).map((g) => g.id));
  const todo: { id: string; runId: string }[] = [];
  for (const r of readRecords<Run3Record>(results)) {
    const t = transcriptOf(results, r);
    if (!t) continue;
    for (const id of generationIds(r, t)) if (!have.has(id)) todo.push({ id, runId: r.runId });
  }
  console.log(`${todo.length} generations to fetch (${have.size} already fetched)`);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const { id, runId } = todo[next++];
      appendFileSync(out, JSON.stringify(await fetchOne(id, runId)) + '\n');
      if (++done % 250 === 0) console.log(`${done}/${todo.length}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  console.log(`wrote ${out}`);
}

function report(results: string) {
  const runs = new Map(readRecords<Run3Record>(results).map((r) => [r.runId, r]));
  const gens = readRecords<Generation>(`${results.replace(/\.jsonl$/, '')}.billing.jsonl`).filter((g) => !g.error);
  const byGroup = new Map<string, Generation[]>();
  for (const g of gens) {
    const r = runs.get(g.runId);
    if (!r) continue;
    const k = `${r.model}|${r.arm}`;
    (byGroup.get(k) ?? byGroup.set(k, []).get(k)!).push(g);
  }
  console.log('| Model | Arm | Requests | Prompt tokens | Cached | Cache hit rate | Runs served by >1 upstream | Upstreams | Billed |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const [k, gs] of [...byGroup].sort()) {
    const [model, arm] = k.split('|');
    const prompt = gs.reduce((s, g) => s + (g.promptTokens ?? 0), 0);
    const cached = gs.reduce((s, g) => s + (g.cachedTokens ?? 0), 0);
    const perRun = new Map<string, Set<string>>();
    for (const g of gs) (perRun.get(g.runId) ?? perRun.set(g.runId, new Set()).get(g.runId)!).add(g.provider ?? '?');
    const switched = [...perRun.values()].filter((s) => s.size > 1).length;
    const hosts = new Map<string, number>();
    for (const g of gs) hosts.set(g.provider ?? '?', (hosts.get(g.provider ?? '?') ?? 0) + 1);
    const hostList = [...hosts].sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h} ${n}`).join(', ');
    console.log(`| ${model} | ${arm} | ${gs.length} | ${prompt.toLocaleString('en-US')} | ${cached.toLocaleString('en-US')} | ${prompt ? ((100 * cached) / prompt).toFixed(1) : '–'}% | ${switched}/${perRun.size} | ${hostList} | $${gs.reduce((s, g) => s + (g.costUsd ?? 0), 0).toFixed(4)} |`);
  }
  const failed = readRecords<Generation>(`${results.replace(/\.jsonl$/, '')}.billing.jsonl`).filter((g) => g.error && !gens.some((x) => x.id === g.id)).length;
  if (failed) console.log(`\n${failed} generation record(s) could not be fetched.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, results] = process.argv.slice(2);
  if (cmd === 'fetch') await fetchAll(path.resolve(results));
  else if (cmd === 'report') report(path.resolve(results));
  else console.log('usage: node bench/exp3/billing.ts fetch|report <results.jsonl>');
}
