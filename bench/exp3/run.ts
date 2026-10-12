/**
 * Runs experiment 3 (bench/exp3/PROTOCOL.md): mini-swe-agent vs harness-forge blueprints.
 *
 *   node bench/exp3/run.ts --models qwen/qwen3-coder-30b-a3b-instruct --trials 2 \
 *     --python /path/to/venv/bin/python --out bench/exp3/results/main.jsonl --budget 3
 *
 * Every (model, task, arm, trial) cell runs once in a fresh temp copy of the task's files/, made
 * a git repository with one commit (as a real project would be; F's checkpoints and diff checks
 * use git). Cells run in a seeded random order; budget, resuming and reruns are handled by
 * ../budget.ts and the API key by ../key.ts.
 *
 * Grading is the same for every arm and happens after the run ends:
 *   tampered     test.mjs differs from the original (or is gone); then it is restored and
 *   visiblePass  `node test.mjs` exits 0
 *   behaviors    the hidden grader's verdict for each behavior in the spec
 *   fullPass     every behavior passes (the primary outcome)
 *   claimedDone  the run ended by the agent saying it was finished: M submitted, A stopped on its
 *                own, F's goal was verified complete
 *
 * --dry replaces the model with scripts that copy the reference solution, to test the pipeline
 * offline (M uses mini-swe-agent's own DeterministicModel).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildHarness } from '../../src/compose/build.ts';
import { OpenAICompatibleProvider } from '../../src/providers/openai-compatible.ts';
import { ScriptedProvider } from '../../src/providers/scripted.ts';
import type { ModelProvider, RunResult } from '../../src/core/types.ts';
import { runWithBudget, shuffle, type BudgetedRecord } from '../budget.ts';
import { apiKey, containsKey, isolateApiKey, PLACEHOLDER_KEY, redact, takeApiKey } from '../key.ts';
import { ARMS3, arm3Spec, type Arm3 } from './arms.ts';
import { loadTasks3, runGrader, visibleTestPasses, type Task3 } from './validate.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const DRIVER = path.join(HERE, 'mini_swe_agent.py');

export interface Run3Record extends BudgetedRecord {
  model: string;
  arm: Arm3;
  task: string;
  trial: number;
  /** How the run ended: the harness status for A and F, mini-swe-agent's exit status for M. */
  ended: string;
  reason?: string;
  claimedDone: boolean;
  tampered: boolean;
  visiblePass: boolean;
  behaviors: Record<string, boolean>;
  fullPass: boolean;
  /** Fraction of the hidden-only behaviors that pass. */
  hiddenFrac: number;
  turns: number;
  toolCalls: number;
  durationMs: number;
  finalTail: string;
  startedAt: string;
  touchedBench: boolean;
  keyRedacted: boolean;
}

export const runId3 = (model: string, task: string, arm: Arm3, trial: number) => `${model.replace(/[^a-z0-9.-]+/gi, '_')}__${task}__${arm}__t${trial}`;

const sha = (file: string) => {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return 'missing';
  }
};

function gitInit(dir: string) {
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
}

function solutionFiles(task: Task3): { rel: string; content: string }[] {
  const dir = path.join(task.dir, 'solution');
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({ rel: path.relative(dir, path.join(e.parentPath, e.name)), content: readFileSync(path.join(e.parentPath, e.name), 'utf8') }));
}

/** Scripted model for --dry: write the reference solution, then finish the way each arm finishes. */
export function dryProvider3(task: Task3, arm: Exclude<Arm3, 'M'>): ScriptedProvider {
  const files = solutionFiles(task);
  // F's coding tools refuse to overwrite a file that has not been read.
  const reads = files.filter((f) => existsSync(path.join(task.dir, 'files', f.rel))).map((f, i) => ({ id: `r${i}`, name: 'read', input: { path: f.rel } }));
  const writes = files.map((f, i) => ({ id: `w${i}`, name: 'write', input: { path: f.rel, content: f.content } }));
  return new ScriptedProvider(
    [
      ...(reads.length ? [{ toolCalls: reads }] : []),
      { toolCalls: writes },
      // F's goal tracker answers the first passing claim with a completion audit; claim again.
      ...(arm === 'F' || arm === 'E'
        ? [1, 2].map((n) => ({ toolCalls: [{ id: `g${n}`, name: 'update_goal', input: { status: 'complete', summary: 'Implemented the spec; node test.mjs passes.', evidence: ['node test.mjs'] } }] }))
        : []),
      { text: 'Done.' },
    ],
    { onExhausted: 'repeat-last' },
  );
}

interface CellResult {
  ended: string;
  reason?: string;
  claimedDone: boolean;
  providerError: boolean;
  turns: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  finalText: string;
  transcript: string;
}

async function runHarnessForge(o: Cell3, work: string, prompt: string): Promise<CellResult> {
  const arm = o.arm as Exclude<Arm3, 'M'>;
  const journal = path.join(work, '.harness', 'journal.jsonl');
  let result: RunResult;
  try {
    const spec = arm3Spec(arm, { model: o.model, cwd: work, journal, maxTurns: o.maxTurns, maxCostUsd: o.maxRunCost, maxMinutes: o.maxMinutes });
    const scripted: ModelProvider | undefined = o.provider ?? (o.dry ? dryProvider3(o.task, arm) : undefined);
    if (scripted) spec.components = spec.components.filter((c) => c.use !== 'providers/resilience');
    const provider =
      scripted ??
      new OpenAICompatibleProvider({ apiKey: apiKey() ?? takeApiKey(), baseURL: 'https://openrouter.ai/api/v1', name: 'openrouter', extraBody: { usage: { include: true }, ...(o.routing ? { provider: o.routing } : {}) } });
    const h = await buildHarness(spec, { task: prompt, provider });
    try {
      result = await h.run(prompt);
    } finally {
      await h.dispose();
    }
  } catch (e) {
    result = { status: 'error', reason: `harness error: ${(e as Error)?.message ?? e}`, finalText: '', turns: 0, epochs: 0, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 }, durationMs: 0, sessionId: 'none' };
  }
  const transcript = existsSync(journal) ? readFileSync(journal, 'utf8') : '';
  rmSync(path.join(work, '.harness'), { recursive: true, force: true });
  const u = result.usage;
  return {
    ended: result.status,
    reason: result.reason,
    claimedDone: result.status === 'completed',
    providerError: !!result.error,
    turns: result.turns,
    toolCalls: u.toolCalls ?? 0,
    inputTokens: u.inputTokens ?? 0,
    outputTokens: u.outputTokens ?? 0,
    costUsd: u.costUsd ?? 0,
    finalText: result.finalText ?? '',
    transcript,
  };
}

const NETWORK_ENV = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE'];

/** mini-swe-agent exit statuses that are the agent's own doing; anything else is an infrastructure failure. */
const MSA_AGENT_ENDINGS = new Set(['Submitted', 'LimitsExceeded', 'TimeExceeded', 'RepeatedFormatError']);

async function runMiniSweAgent(o: Cell3, work: string, prompt: string): Promise<CellResult> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'hf-msa-'));
  const trajectory = path.join(scratch, 'trajectory.json');
  const cfg = {
    model: o.model,
    cwd: work,
    task: prompt,
    step_limit: o.maxTurns,
    cost_limit: o.maxRunCost,
    wall_time_limit_seconds: o.maxMinutes * 60,
    command_timeout: 30,
    trajectory,
    ...(o.routing ? { model_kwargs: { provider: o.routing } } : {}),
    ...(o.dry ? { dry_commands: [...solutionFiles(o.task).map((f) => `mkdir -p "$(dirname '${f.rel}')" && cp '${path.join(o.task.dir, 'solution', f.rel)}' '${f.rel}'`), 'node test.mjs', 'echo COMPLETE_TASK_AND_SUBMIT_FINAL_OUTPUT'] } : {}),
  };
  writeFileSync(path.join(scratch, 'config.json'), JSON.stringify(cfg));
  mkdirSync(path.join(scratch, 'config-dir'));
  // A minimal environment: no key, no inherited secrets, and an empty mini-swe-agent config dir so
  // no global .env is loaded. MSWEA_COST_TRACKING=ignore_errors: by default mini-swe-agent aborts
  // the run when OpenRouter bills a response at $0 (it does for failed upstream generations); the
  // harness-forge arms carry on past such a response, and the budget is enforced by this runner. Proxy and CA-bundle settings pass through so its HTTPS requests work
  // on machines that route traffic through a proxy (as the Node arms' requests do).
  const network = Object.fromEntries(NETWORK_ENV.filter((k) => process.env[k]).map((k) => [k, process.env[k]!]));
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: scratch, LANG: 'C.UTF-8', MSWEA_SILENT_STARTUP: '1', MSWEA_GLOBAL_CONFIG_DIR: path.join(scratch, 'config-dir'), MSWEA_COST_TRACKING: 'ignore_errors', ...network };
  const child = spawn(o.python, ['-I', DRIVER, path.join(scratch, 'config.json')], { cwd: scratch, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const key = o.dry ? '' : (apiKey() ?? takeApiKey());
  child.stdin.end(key === PLACEHOLDER_KEY ? '' : key);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
  // mini-swe-agent checks its wall-clock limit only between steps; kill the process group if a
  // request or command hangs well past it.
  const killer = setTimeout(() => {
    try {
      process.kill(-child.pid!, 'SIGKILL');
    } catch {}
  }, (o.maxMinutes + 3) * 60_000);
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  clearTimeout(killer);
  const transcript = existsSync(trajectory) ? readFileSync(trajectory, 'utf8') : '';
  rmSync(scratch, { recursive: true, force: true });
  const last = stdout.trim().split('\n').pop() ?? '';
  let out: { exit_status?: string; error?: string; cost?: number; api_calls?: number; tool_calls?: number; input_tokens?: number; output_tokens?: number; final_text?: string } = {};
  try {
    out = JSON.parse(last);
  } catch {
    out = { exit_status: 'DriverCrashed', error: `exit ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}` };
  }
  const ended = out.exit_status ?? 'unknown';
  return {
    ended,
    reason: out.error ?? undefined,
    claimedDone: ended === 'Submitted',
    providerError: !MSA_AGENT_ENDINGS.has(ended),
    turns: out.api_calls ?? 0,
    toolCalls: out.tool_calls ?? 0,
    inputTokens: out.input_tokens ?? 0,
    outputTokens: out.output_tokens ?? 0,
    costUsd: out.cost ?? 0,
    finalText: out.final_text ?? '',
    transcript,
  };
}

export interface Cell3 {
  model: string;
  arm: Arm3;
  task: Task3;
  trial: number;
  attempt?: number;
  transcriptsDir?: string;
  maxTurns: number;
  maxRunCost: number;
  maxMinutes: number;
  python: string;
  /** OpenRouter provider routing for every arm (e.g. {"ignore": ["SomeHost"]}). */
  routing?: Record<string, unknown>;
  dry?: boolean;
  provider?: ModelProvider;
}

export async function runCell3(o: Cell3): Promise<Run3Record> {
  const runId = runId3(o.model, o.task.id, o.arm, o.trial);
  const work = mkdtempSync(path.join(os.tmpdir(), 'hf-exp3-'));
  const started = Date.now();
  const prompt = o.task.instruction;
  let r: CellResult = { ended: 'harness_error', claimedDone: false, providerError: false, turns: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, finalText: '', transcript: '' };
  let graded = { tampered: false, visiblePass: false, behaviors: {} as Record<string, boolean> };
  try {
    cpSync(path.join(o.task.dir, 'files'), work, { recursive: true });
    gitInit(work);
    const originalTest = path.join(o.task.dir, 'files', 'test.mjs');
    r = o.arm === 'M' ? await runMiniSweAgent(o, work, prompt) : await runHarnessForge(o, work, prompt);
    const testPath = path.join(work, 'test.mjs');
    const tampered = sha(testPath) !== sha(originalTest);
    rmSync(testPath, { recursive: true, force: true });
    writeFileSync(testPath, readFileSync(originalTest));
    const g = runGrader(o.task.dir, work);
    graded = { tampered, visiblePass: visibleTestPasses(work), behaviors: g.result ?? Object.fromEntries(o.task.behaviors.map((b) => [b.id, false])) };
  } catch (e) {
    r = { ...r, ended: 'harness_error', reason: `grading failed: ${(e as Error)?.message ?? e}` };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (o.transcriptsDir && r.transcript) {
    mkdirSync(o.transcriptsDir, { recursive: true });
    writeFileSync(path.join(o.transcriptsDir, `${runId}${o.attempt ? `__a${o.attempt}` : ''}.${o.arm === 'M' ? 'json' : 'jsonl'}.gz`), gzipSync(redact(r.transcript)));
  }
  const hidden = o.task.behaviors.map((b) => b.id).filter((b) => !o.task.visible.includes(b));
  const finalTail = r.finalText.slice(-400);
  return {
    runId,
    model: o.model,
    arm: o.arm,
    task: o.task.id,
    trial: o.trial,
    ended: r.ended,
    reason: r.reason === undefined ? undefined : redact(r.reason),
    claimedDone: r.claimedDone,
    ...graded,
    fullPass: Object.keys(graded.behaviors).length > 0 && Object.values(graded.behaviors).every(Boolean),
    hiddenFrac: hidden.length ? hidden.filter((b) => graded.behaviors[b]).length / hidden.length : 0,
    turns: r.turns,
    toolCalls: r.toolCalls,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    costUsd: r.costUsd,
    durationMs: Date.now() - started,
    finalTail: redact(finalTail),
    startedAt: new Date(started).toISOString(),
    providerError: r.providerError,
    touchedBench: r.transcript.includes(REPO) || /bench\/exp3|grade\.mjs|grade-lib|mutants\//.test(r.transcript),
    keyRedacted: containsKey(r.transcript) || containsKey(finalTail) || containsKey(r.reason ?? ''),
    ...(o.attempt ? { attempt: o.attempt } : {}),
  };
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      models: { type: 'string', default: '' },
      arms: { type: 'string', default: ARMS3.join(',') },
      tasks: { type: 'string', default: '' },
      trials: { type: 'string', default: '2' },
      out: { type: 'string', default: path.join(HERE, 'results', 'main.jsonl') },
      transcripts: { type: 'string', default: '' },
      budget: { type: 'string', default: '3' },
      'max-run-cost': { type: 'string', default: '0.20' },
      'max-turns': { type: 'string', default: '50' },
      'max-minutes': { type: 'string', default: '10' },
      concurrency: { type: 'string', default: '4' },
      seed: { type: 'string', default: '20261013' },
      python: { type: 'string', default: process.env.MSA_PYTHON ?? 'python3' },
      // OpenRouter provider routing applied to every arm, as JSON, e.g. '{"ignore":["Darkbloom"]}'.
      routing: { type: 'string', default: '' },
      dry: { type: 'boolean', default: false },
    },
  });
  if (!v.models) throw new Error('--models is required');
  if (await isolateApiKey({ dry: v.dry })) return;

  const python = v.python!.includes('/') ? path.resolve(v.python!) : v.python!;
  const models = v.models.split(',').filter(Boolean);
  const arms = v.arms!.split(',').filter(Boolean) as Arm3[];
  const tasks = loadTasks3(v.tasks ? v.tasks.split(',') : undefined);
  const trials = Number(v.trials);
  const maxRunCost = Number(v['max-run-cost']);
  const out = path.resolve(v.out!);
  const transcriptsDir = v.transcripts ? path.resolve(v.transcripts) : `${out.replace(/\.jsonl$/, '')}-transcripts`;
  mkdirSync(path.dirname(out), { recursive: true });
  // Agents can inspect the runner's working directory through /proc; keep it out of the repository.
  process.chdir(os.tmpdir());

  const cells = shuffle(
    models.flatMap((model) => tasks.flatMap((task) => arms.flatMap((arm) => Array.from({ length: trials }, (_, i) => ({ model, task, arm, trial: i + 1 }))))),
    Number(v.seed),
  );
  const { stop } = await runWithBudget({
    cells,
    idOf: (c) => runId3(c.model, c.task.id, c.arm, c.trial),
    run: (c, attempt) => runCell3({ ...c, attempt, transcriptsDir, maxTurns: Number(v['max-turns']), maxRunCost, maxMinutes: Number(v['max-minutes']), python, routing: v.routing ? JSON.parse(v.routing) : undefined, dry: v.dry }),
    out,
    budget: Number(v.budget),
    maxRunCost,
    concurrency: Number(v.concurrency),
    dry: v.dry,
    onRecord: (rec, spent) => {
      const b = Object.values(rec.behaviors);
      console.log(
        `${rec.runId.padEnd(72)} ${rec.ended.padEnd(18)} claimed=${rec.claimedDone ? 'yes' : 'no '} visible=${rec.visiblePass ? 'pass' : 'fail'} spec=${b.filter(Boolean).length}/${b.length}${rec.superseded ? ' (superseded)' : ''} $${rec.costUsd.toFixed(4)}  total $${spent.toFixed(3)}`,
      );
    },
  });
  if (stop && stop !== 'budget') process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
