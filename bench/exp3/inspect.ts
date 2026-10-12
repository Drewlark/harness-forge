/**
 * Stage 2 diagnosis (bench/exp3/PROTOCOL.md, "Stage 2"): summarizes runs of the DEV tasks only.
 * Test-task records and transcripts are refused, so the held-out split stays unseen.
 *
 *   node bench/exp3/inspect.ts bench/exp3/results/main.jsonl              per-run table, dev tasks
 *   node bench/exp3/inspect.ts bench/exp3/results/main.jsonl <runId>      one run's step-by-step trace
 */
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { readRecords } from '../budget.ts';
import { SPLIT_FILE } from './validate.ts';
import type { Run3Record } from './run.ts';

const split = JSON.parse(readFileSync(SPLIT_FILE, 'utf8')) as { dev: string[]; test: string[] };
const isDev = (task: string) => split.dev.includes(task);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s).replace(/\s+/g, ' ');

/** One line per step: what the agent did and what came back. */
export function traceLines(arm: string, raw: string): string[] {
  const out: string[] = [];
  if (arm === 'M') {
    const traj = JSON.parse(raw) as { messages: { role: string; content?: unknown; tool_calls?: { function: { arguments: string } }[]; extra?: { actions?: { command: string }[] } }[] };
    for (const m of traj.messages) {
      if (m.role === 'assistant') for (const a of m.extra?.actions ?? []) out.push(`  $ ${clip(a.command, 160)}`);
      else if (m.role === 'tool' || (m.role === 'user' && out.length)) out.push(`    → ${clip(typeof m.content === 'string' ? m.content : JSON.stringify(m.content), 160)}`);
      else if (m.role === 'exit') out.push(`  [exit] ${clip(String(m.content ?? ''), 120)}`);
    }
    return out;
  }
  for (const line of raw.split('\n').filter(Boolean)) {
    const e = JSON.parse(line);
    if (e.type === 'tool.end') {
      const input = e.call.name === 'bash' ? e.call.input?.command : JSON.stringify(e.call.input);
      out.push(`  ${e.call.name} ${clip(String(input ?? ''), 140)}`);
      out.push(`    → ${e.result?.isError ? '[error] ' : ''}${clip(typeof e.result?.content === 'string' ? e.result.content : JSON.stringify(e.result?.content ?? ''), 160)}`);
    } else if (e.type === 'custom') out.push(`  [${e.name}] ${clip(JSON.stringify(e.data ?? {}), 140)}`);
    else if (e.type === 'stop.blocked' || e.type === 'stop') out.push(`  [${e.type}] ${clip(JSON.stringify(e.reason ?? e.data ?? ''), 140)}`);
    else if (e.type === 'session.end') out.push(`  [end] ${e.result?.status} ${clip(e.result?.reason ?? '', 120)}`);
  }
  return out;
}

function main() {
  const [file, runId] = process.argv.slice(2);
  const records = readRecords<Run3Record>(file).filter((r) => !r.superseded);
  if (runId) {
    const r = records.find((x) => x.runId === runId);
    if (!r) throw new Error(`no run ${runId}`);
    if (!isDev(r.task)) throw new Error(`${r.task} is a test-split task; its transcripts stay unread until stage 2 ends`);
    const dir = `${path.resolve(file).replace(/\.jsonl$/, '')}-transcripts`;
    const t = path.join(dir, `${r.runId}.${r.arm === 'M' ? 'json' : 'jsonl'}.gz`);
    if (!existsSync(t)) throw new Error(`no transcript ${t}`);
    console.log(`${r.runId}: ended ${r.ended}, claimed ${r.claimedDone}, visible ${r.visiblePass}, behaviors ${JSON.stringify(r.behaviors)}`);
    console.log(traceLines(r.arm, gunzipSync(readFileSync(t)).toString('utf8')).join('\n'));
    return;
  }
  console.log('| run | ended | claimed | visible | failed behaviors | turns | cost |\n|---|---|---|---|---|---|---|');
  for (const r of records.filter((x) => isDev(x.task)).sort((a, b) => a.runId.localeCompare(b.runId))) {
    const failed = Object.entries(r.behaviors).filter(([, v]) => !v).map(([k]) => k);
    console.log(`| ${r.runId} | ${r.ended} | ${r.claimedDone ? 'yes' : 'no'} | ${r.visiblePass ? 'pass' : 'fail'} | ${failed.join(', ') || '–'} | ${r.turns} | $${r.costUsd.toFixed(4)} |`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
