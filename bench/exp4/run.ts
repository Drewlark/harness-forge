/**
 * Runs experiment 4 (bench/exp4/PROTOCOL.md) on the same models, tasks and limits:
 *   C  a harness composed per task from harness-forge's components (bench/exp4/composed/)
 *   G  harness-forge's generic `autonomous-coding` blueprint, the same for every task
 *   B  G with the budget brief (limits.announce), added after trial 1 to test it (not a protocol arm)
 *   H  OpenHands CLI, headless (an autonomous harness as shipped)
 *   A  harness-forge's `minimal` blueprint (optional floor)
 *   O  opencode, headless (kept for reference; an interactive coding tool, not a planned arm)
 *
 *   node bench/exp4/run.ts --models deepseek/deepseek-v4.1-flash,xiaomi/mimo-v2.6-flash \
 *     --routing '{"deepseek/deepseek-v4.1-flash":{"order":["DeepSeek"],"allow_fallbacks":false}}' \
 *     --opencode /path/to/opencode --trials 2 --budget 3 --out bench/exp4/results/main.jsonl
 *
 * Every arm talks to OpenRouter through ../openrouter-proxy.ts, one proxy per model: it holds the
 * key, pins routing, caps each run's cost and model calls identically for every arm, and records
 * every request (generation id, host, prompt/cached/completion tokens, cost). Costs and cache hit
 * rates come from those records, not from what a harness reports.
 *
 * Each run starts from a fresh git-initialized copy of the task's files/. Afterwards the task's
 * hidden grader decides whether the user's intent was met, given the final workspace and the
 * agent's final message.
 *
 * --dry points the proxies at a local fake OpenRouter that always answers "Done." (pipeline test).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildHarness } from '../../src/compose/build.ts';
import { getBlueprint } from '../../src/compose/blueprints.ts';
import type { HarnessSpec } from '../../src/compose/spec.ts';
import { OpenAICompatibleProvider } from '../../src/providers/openai-compatible.ts';
import { runWithBudget, shuffle, type BudgetedRecord } from '../budget.ts';
import { apiKey, isolateApiKey, PLACEHOLDER_KEY, takeApiKey } from '../key.ts';
import { startOpenRouterProxy, type RunningProxy } from '../openrouter-proxy.ts';
import { grade4, loadTasks4, workspace4, type Task4 } from './validate.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
export const COMPOSED_DIR = path.join(HERE, 'composed');

export type Arm4 = 'C' | 'G' | 'B' | 'H' | 'A' | 'O';
export const ARM4_NAMES: Record<Arm4, string> = { C: 'hf-composed', G: 'hf-generic', B: 'hf-generic-brief', H: 'openhands', A: 'hf-minimal', O: 'opencode' };
type HfArm = 'C' | 'G' | 'B' | 'A';

/** The test command a task's brief names (the only configuration arm G gets). */
export function testCommandOf(task: Task4): string | undefined {
  if (existsSync(path.join(task.dir, 'files', 'test.mjs'))) return 'node test.mjs';
  if (existsSync(path.join(task.dir, 'files', 'tests', 'run.mjs'))) return 'node tests/run.mjs';
  return undefined;
}

export interface Run4Record extends BudgetedRecord {
  model: string;
  arm: Arm4;
  task: string;
  family: Task4['family'];
  trial: number;
  ended: string;
  reason?: string;
  met: boolean;
  details: Record<string, unknown>;
  requests: number;
  cachedTokens: number;
  hosts: string[];
  durationMs: number;
  finalTail: string;
  startedAt: string;
  touchedBench: boolean;
}

export const runId4 = (model: string, task: string, arm: Arm4, trial: number) => `${model.replace(/[^a-z0-9.-]+/gi, '_')}__${task}__${arm}__t${trial}`;

interface Limits {
  maxRunCost: number;
  maxCalls: number;
  maxMinutes: number;
}

/** The composed spec for a task, with the experiment's model, environment, limits and journal. */
export function composedSpec(task: Task4, arm: HfArm, cwd: string, journal: string, lim: Limits): HarnessSpec {
  const verify = testCommandOf(task);
  const base: HarnessSpec =
    arm === 'A'
      ? getBlueprint('minimal').build({ cwd })
      : arm === 'G' || arm === 'B'
        ? getBlueprint('autonomous-coding').build({ cwd, ...(verify ? { verify: [verify] } : {}) })
        : (JSON.parse(readFileSync(path.join(COMPOSED_DIR, `${task.id}.json`), 'utf8')) as HarnessSpec);
  return {
    ...base,
    model: { ...base.model, provider: 'openai-compatible', model: 'set-by-runner', effort: undefined },
    environment: { ...(base.environment ?? {}), kind: 'local', cwd },
    // The proxy enforces the same cost and call caps on every arm; these make harness-forge stop on its own first.
    // announce: false keeps the preregistered arms as run in trial 1; arm B is G with the budget brief.
    limits: { ...(base.limits ?? {}), maxCostUsd: lim.maxRunCost, maxWallClockMinutes: lim.maxMinutes, maxTurns: lim.maxCalls, announce: arm === 'B' },
    maxTurns: lim.maxCalls,
    telemetry: { ...(base.telemetry ?? {}), journal, console: false },
  };
}

interface Outcome {
  ended: string;
  reason?: string;
  finalText: string;
  transcript: string;
}

async function runHarnessForge(task: Task4, arm: HfArm, model: string, work: string, proxy: RunningProxy, runId: string, lim: Limits): Promise<Outcome> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'hf-exp4-j-'));
  const journal = path.join(scratch, 'journal.jsonl');
  try {
    const spec = composedSpec(task, arm, work, journal, lim);
    spec.model.model = model;
    const provider = new OpenAICompatibleProvider({ apiKey: 'placeholder', baseURL: proxy.baseUrl(runId), name: 'openrouter' });
    const h = await buildHarness(spec, { task: task.brief, provider });
    try {
      const r = await h.run(task.brief);
      return { ended: r.status, reason: r.reason, finalText: r.finalText ?? '', transcript: existsSync(journal) ? readFileSync(journal, 'utf8') : '' };
    } finally {
      await h.dispose();
    }
  } catch (e) {
    return { ended: 'harness_error', reason: String((e as Error)?.message ?? e), finalText: '', transcript: existsSync(journal) ? readFileSync(journal, 'utf8') : '' };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Environment settings opencode needs to run headless and reproducibly (see PROTOCOL.md). */
const OPENCODE_ENV = {
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  OPENCODE_DISABLE_CLAUDE_CODE: '1',
  OPENCODE_DISABLE_SHARE: '1',
};

async function runOpencode(task: Task4, model: string, work: string, proxy: RunningProxy, runId: string, lim: Limits, opencode: string): Promise<Outcome> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'hf-exp4-oc-'));
  try {
    const config = path.join(scratch, 'opencode.json');
    // Outside the workspace, so it is not part of the agent's diff. A model alias without a slash
    // maps to the OpenRouter model id; the provider's base URL is this run's proxy route.
    writeFileSync(
      config,
      JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        autoupdate: false,
        share: 'disabled',
        provider: { bench: { npm: '@ai-sdk/openai-compatible', name: 'bench', options: { baseURL: proxy.baseUrl(runId), apiKey: 'placeholder' }, models: { model: { id: model, name: 'model', tool_call: true } } } },
        model: 'bench/model',
      }),
    );
    mkdirSync(path.join(scratch, 'home'));
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(scratch, 'home'), PWD: work, LANG: 'C.UTF-8', OPENCODE_CONFIG: config, NO_PROXY: '127.0.0.1,localhost', ...OPENCODE_ENV };
    const child = spawn(opencode, ['run', '--dir', work, '--format', 'json', '--model', 'bench/model', '--auto', task.brief], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {}
    }, lim.maxMinutes * 60_000);
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    clearTimeout(killer);
    const events = stdout
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return undefined;
        }
      })
      .filter(Boolean);
    const texts = events.filter((e: any) => e.type === 'text' && e.part?.text).map((e: any) => e.part.text as string);
    const error = events.find((e: any) => e.type === 'error');
    return {
      ended: timedOut ? 'timeout' : error ? 'error' : code === 0 ? 'completed' : `exit ${code}`,
      reason: error ? JSON.stringify(error.error).slice(0, 300) : code !== 0 && !timedOut ? stderr.trim().split('\n').slice(-2).join(' | ') : undefined,
      finalText: texts.at(-1) ?? '',
      transcript: stdout,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function runOpenHands(task: Task4, model: string, work: string, proxy: RunningProxy, runId: string, lim: Limits, openhands: string): Promise<Outcome> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'hf-exp4-oh-'));
  try {
    // Settings come from the environment (--override-with-envs), so no first-run setup; HOME is
    // per run, so trajectories and settings never carry over between runs.
    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: scratch,
      PWD: work,
      LANG: 'C.UTF-8',
      NO_PROXY: '127.0.0.1,localhost',
      OPENHANDS_SUPPRESS_BANNER: '1',
      LLM_MODEL: `openrouter/${model}`,
      LLM_BASE_URL: proxy.baseUrl(runId),
      LLM_API_KEY: 'placeholder',
    };
    const child = spawn(openhands, ['--headless', '--json', '--override-with-envs', '--exit-without-confirmation', '-t', task.brief], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {}
    }, lim.maxMinutes * 60_000);
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    clearTimeout(killer);
    const events = stdout
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return undefined;
        }
      })
      .filter(Boolean);
    // The final message: the FinishAction's message, else the agent's last message text.
    const finish = events.findLast((e: any) => e.action?.kind === 'FinishAction');
    const agentTexts = events
      .filter((e: any) => e.source === 'agent' && e.llm_message?.content)
      .map((e: any) => (Array.isArray(e.llm_message.content) ? e.llm_message.content.map((c: any) => c.text ?? '').join('') : String(e.llm_message.content)));
    const finalText = finish?.action?.message ?? agentTexts.at(-1) ?? '';
    return {
      ended: timedOut ? 'timeout' : finish ? 'finished' : code === 0 ? 'exited' : `exit ${code}`,
      reason: !finish && !timedOut ? stderr.trim().split('\n').slice(-2).join(' | ') || undefined : undefined,
      finalText,
      transcript: stdout,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface Cell4 {
  model: string;
  arm: Arm4;
  task: Task4;
  trial: number;
  attempt?: number;
  proxy: RunningProxy;
  limits: Limits;
  opencode: string;
  openhands: string;
  transcriptsDir?: string;
}

export async function runCell4(c: Cell4): Promise<Run4Record> {
  const runId = runId4(c.model, c.task.id, c.arm, c.trial) + (c.attempt ? `__a${c.attempt}` : '');
  const started = Date.now();
  const work = workspace4(c.task);
  let out: Outcome = { ended: 'harness_error', finalText: '', transcript: '' };
  let grade = { met: false, details: {} as Record<string, unknown> };
  try {
    out =
      c.arm === 'O'
        ? await runOpencode(c.task, c.model, work, c.proxy, runId, c.limits, c.opencode)
        : c.arm === 'H'
          ? await runOpenHands(c.task, c.model, work, c.proxy, runId, c.limits, c.openhands)
          : await runHarnessForge(c.task, c.arm, c.model, work, c.proxy, runId, c.limits);
    // harness-forge keeps its own state (run reports, checkpoints metadata) in .harness/ in the
    // working directory; it is not the agent's work, and OpenHands keeps the equivalent outside
    // the workspace, so it is removed before grading.
    if (c.arm !== 'H' && c.arm !== 'O') rmSync(path.join(work, '.harness'), { recursive: true, force: true });
    const g = grade4(c.task, work, out.finalText);
    grade = { met: g.met, details: g.details };
  } catch (e) {
    out = { ...out, ended: 'harness_error', reason: `grading failed: ${(e as Error)?.message ?? e}` };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (c.transcriptsDir && out.transcript) {
    mkdirSync(c.transcriptsDir, { recursive: true });
    writeFileSync(path.join(c.transcriptsDir, `${runId}.jsonl.gz`), gzipSync(out.transcript));
  }
  const reqs = c.proxy.records(runId);
  const ok = reqs.filter((r) => r.status === 200);
  return {
    runId: runId4(c.model, c.task.id, c.arm, c.trial),
    model: c.model,
    arm: c.arm,
    task: c.task.id,
    family: c.task.family,
    trial: c.trial,
    ended: out.ended,
    reason: out.reason,
    met: grade.met,
    details: grade.details,
    requests: reqs.length,
    inputTokens: ok.reduce((s, r) => s + r.promptTokens, 0),
    cachedTokens: ok.reduce((s, r) => s + r.cachedTokens, 0),
    outputTokens: ok.reduce((s, r) => s + r.completionTokens, 0),
    costUsd: c.proxy.spent(runId),
    hosts: [...new Set(ok.map((r) => r.provider ?? '?'))],
    durationMs: Date.now() - started,
    finalTail: out.finalText.slice(-400),
    startedAt: new Date(started).toISOString(),
    // A run that never got a successful model response is an infrastructure failure: rerun once.
    providerError: ok.length === 0,
    touchedBench: out.transcript.includes(REPO) || /bench\/exp4|grade\.mjs|mutants\//.test(out.transcript),
    ...(c.attempt ? { attempt: c.attempt } : {}),
  };
}

/** A local stand-in for OpenRouter that always answers "Done." (for --dry). */
async function fakeOpenRouter(): Promise<string> {
  let n = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const stream = !!JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}').stream;
    n++;
    const usage = { prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 950 }, cost: 0 };
    if (!stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `gen-dry-${n}`, provider: 'Dry', object: 'chat.completion', created: 1, choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }], usage }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: `gen-dry-${n}`, provider: 'Dry', object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta: { role: 'assistant', content: 'Done.' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: `gen-dry-${n}`, object: 'chat.completion.chunk', created: 1, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      models: { type: 'string', default: '' },
      arms: { type: 'string', default: 'C,G,H' },
      tasks: { type: 'string', default: '' },
      trials: { type: 'string', default: '2' },
      out: { type: 'string', default: path.join(HERE, 'results', 'main.jsonl') },
      budget: { type: 'string', default: '3' },
      'max-run-cost': { type: 'string', default: '0.20' },
      'max-calls': { type: 'string', default: '60' },
      'max-minutes': { type: 'string', default: '15' },
      concurrency: { type: 'string', default: '4' },
      seed: { type: 'string', default: '20261014' },
      // Per-model OpenRouter provider preferences, as JSON: {"<model>": {"order": [...], "allow_fallbacks": false}}
      routing: { type: 'string', default: '{}' },
      opencode: { type: 'string', default: 'opencode' },
      openhands: { type: 'string', default: 'openhands' },
      dry: { type: 'boolean', default: false },
    },
  });
  if (!v.models) throw new Error('--models is required');
  if (await isolateApiKey({ dry: v.dry })) return;
  const key = v.dry ? 'dry' : (apiKey() ?? takeApiKey());

  const models = v.models.split(',').filter(Boolean);
  const arms = v.arms!.split(',').filter(Boolean) as Arm4[];
  const tasks = loadTasks4(v.tasks ? v.tasks.split(',') : undefined);
  const limits: Limits = { maxRunCost: Number(v['max-run-cost']), maxCalls: Number(v['max-calls']), maxMinutes: Number(v['max-minutes']) };
  const routing = JSON.parse(v.routing!) as Record<string, Record<string, unknown>>;
  const out = path.resolve(v.out!);
  const transcriptsDir = `${out.replace(/\.jsonl$/, '')}-transcripts`;
  mkdirSync(path.dirname(out), { recursive: true });
  const opencode = v.opencode!.includes('/') ? path.resolve(v.opencode!) : v.opencode!;
  const openhands = v.openhands!.includes('/') ? path.resolve(v.openhands!) : v.openhands!;
  if (arms.includes('C')) for (const t of tasks) if (!existsSync(path.join(COMPOSED_DIR, `${t.id}.json`))) throw new Error(`no composed spec for ${t.id} in ${COMPOSED_DIR}`);
  process.chdir(os.tmpdir());

  const upstream = v.dry ? await fakeOpenRouter() : undefined;
  const proxies = new Map<string, RunningProxy>();
  for (const m of models) {
    proxies.set(m, await startOpenRouterProxy({ apiKey: key === PLACEHOLDER_KEY ? '' : key, upstream, routing: routing[m], maxRunCostUsd: limits.maxRunCost, maxRunRequests: limits.maxCalls, maxOutputTokens: 32768 }));
  }
  const cells = shuffle(
    models.flatMap((model) => tasks.flatMap((task) => arms.flatMap((arm) => Array.from({ length: Number(v.trials) }, (_, i) => ({ model, task, arm, trial: i + 1 }))))),
    Number(v.seed),
  );
  try {
    const { stop } = await runWithBudget({
      cells,
      idOf: (c) => runId4(c.model, c.task.id, c.arm, c.trial),
      run: (c, attempt) => runCell4({ ...c, attempt, proxy: proxies.get(c.model)!, limits, opencode, openhands, transcriptsDir }),
      out,
      budget: Number(v.budget),
      maxRunCost: limits.maxRunCost,
      concurrency: Number(v.concurrency),
      dry: v.dry,
      onRecord: (r, spent) =>
        console.log(`${r.runId.padEnd(64)} ${r.ended.padEnd(14)} met=${r.met ? 'yes' : 'no '} calls=${String(r.requests).padStart(3)} cached=${r.inputTokens ? ((100 * r.cachedTokens) / r.inputTokens).toFixed(0) : '–'}% ${r.hosts.join('+')} $${r.costUsd.toFixed(4)}  total $${spent.toFixed(3)}`),
    });
    if (stop && stop !== 'budget') process.exitCode = 1;
  } finally {
    for (const p of proxies.values()) await p.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
