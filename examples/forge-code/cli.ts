#!/usr/bin/env node
/**
 * forge-code CLI.
 *
 *   node examples/forge-code/cli.ts                                  # interactive, Anthropic (ANTHROPIC_API_KEY)
 *   node examples/forge-code/cli.ts --base-url http://localhost:11434/v1 --model qwen3.5:4b   # any OpenAI-compatible server
 *   node examples/forge-code/cli.ts -p "fix the failing test" --verify "npm test" --mode acceptEdits
 *   node examples/forge-code/cli.ts --resume .harness/forge-code/<session>.jsonl
 *
 *   node examples/forge-code/cli.ts -p "..." --allow "Bash(npm run lint)" --no-sandbox   # -p runs in the OS sandbox unless --no-sandbox
 *
 * In the REPL: /mode <default|acceptEdits|plan>, /todos, /cost, /compact, /clear, /exit.
 * Ctrl-C interrupts the current request (the conversation continues); Ctrl-C at an empty prompt exits.
 */
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Session, jsonlJournal, loadJournal, resumeInput, getTodos, type PermissionResolver, type RunResult } from '../../src/index.ts';
import { setPermissionMode, type PermissionMode } from '../../src/guardrails/index.ts';
import { consoleSink } from '../../src/telemetry/index.ts';
import { forgeCode } from './agent.ts';

const { values: a } = parseArgs({
  allowNegative: true,
  options: {
    model: { type: 'string', default: process.env.FORGE_MODEL ?? 'claude-sonnet-5-5' },
    'base-url': { type: 'string', default: process.env.FORGE_BASE_URL },
    'context-window': { type: 'string' },
    cwd: { type: 'string', default: process.cwd() },
    prompt: { type: 'string', short: 'p' },
    mode: { type: 'string' },
    allow: { type: 'string', multiple: true },
    sandbox: { type: 'boolean' },
    network: { type: 'string' },
    verify: { type: 'string' },
    'max-cost': { type: 'string' },
    'max-turns': { type: 'string' },
    resume: { type: 'string' },
    verbose: { type: 'boolean', short: 'v', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});
if (a.help) {
  console.log(
    `forge-code [-p prompt] [--model m] [--base-url url] [--mode default|acceptEdits|plan] [--allow rule]... [--[no-]sandbox (default on with -p)] [--network packages|none|all] [--verify cmd] [--max-cost usd] [--max-turns n] [--resume journal] [--cwd dir] [-v]`,
  );
  process.exit(0);
}

const oneShot = a.prompt !== undefined;
// One-shot: nobody to ask, so workspace edits are allowed and anything else must be allowed by a rule (or --sandbox).
const mode = (a.mode ?? (oneShot ? 'acceptEdits' : 'default')) as PermissionMode;
const cwd = path.resolve(a.cwd!);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
// Every line goes through here (rl.question() drops lines that arrive while no question is pending).
// Typed while the agent works, a line is a message to it, delivered at its next turn (session.steer),
// so it can never be taken as the answer to a later approval prompt. Piped input is read in order.
const lines: string[] = [];
const waiting: Array<(l: string | null) => void> = [];
let stdinClosed = false;
let running = false;
rl.on('line', (l) => {
  if (waiting.length) waiting.shift()!(l);
  else if (running && process.stdin.isTTY && l.trim()) {
    session.steer(l.trim());
    console.error(`  ↳ queued for the agent's next turn: ${l.trim()}`);
  } else lines.push(l);
});
rl.on('close', () => {
  stdinClosed = true;
  for (const w of waiting.splice(0)) w(null);
});
function ask(prompt: string): Promise<string | null> {
  process.stdout.write(prompt);
  if (lines.length) return Promise.resolve(lines.shift()!);
  if (stdinClosed) return Promise.resolve(null);
  return new Promise((resolve) => waiting.push(resolve));
}

// Approval prompt for 'ask' decisions. "a" remembers the answer for identical calls this session.
const always = new Set<string>();
const approve: PermissionResolver = async (call, reason) => {
  const key = `${call.name}:${JSON.stringify(call.input)}`;
  if (always.has(key)) return { decision: 'allow' };
  const shown = describeCall(call.name, call.input as Record<string, unknown>);
  let ans = '';
  for (let prompt = `\n? allow ${call.name}: ${shown}\n  (${reason}) [y/N/a] `; ; prompt = '  please answer y, n or a (Enter = n): ') {
    const got = await ask(prompt);
    ans = (got ?? 'n').trim().toLowerCase();
    if (['', 'y', 'yes', 'n', 'no', 'a', 'always'].includes(ans)) break;
  }
  if (ans === 'always') ans = 'a';
  if (ans === 'yes') ans = 'y';
  if (ans === 'a') always.add(key);
  return ans === 'y' || ans === 'a' ? { decision: 'allow' } : { decision: 'deny', reason: "the user declined this action. Don't retry it or a variant of it; ask the user what they want instead." };
};

/** One readable line (or a short diff) for an approval prompt, instead of the raw JSON input. */
function describeCall(name: string, input: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const lines = (t: string) => t.split('\n').length;
  const clip = (t: string, n = 6) => {
    const ls = t.split('\n');
    return ls.slice(0, n).join('\n') + (ls.length > n ? `\n… (${ls.length - n} more lines)` : '');
  };
  if (name === 'bash') return str(input.command);
  if (name === 'write') return `${str(input.path)} (${lines(str(input.content))} lines)\n${clip(str(input.content)).replace(/^/gm, '    ')}`;
  if (name === 'edit') return `${str(input.path)}\n${clip(str(input.old_string)).replace(/^/gm, '  - ')}\n${clip(str(input.new_string)).replace(/^/gm, '  + ')}`;
  if (name === 'multi_edit') return `${str(input.path)} (${Array.isArray(input.edits) ? input.edits.length : 0} edits)`;
  const json = JSON.stringify(input);
  return json.length > 300 ? json.slice(0, 300) + '…' : json;
}

const { config, wired, warnings } = await forgeCode({
  cwd,
  model: a.model!,
  baseURL: a['base-url'],
  contextWindow: a['context-window'] ? Number(a['context-window']) : undefined,
  mode,
  allow: a.allow,
  approve: oneShot ? undefined : approve,
  // Unattended runs go in the OS sandbox by default, where commands need no approval; --no-sandbox opts out.
  sandbox: a.sandbox ?? oneShot,
  network: a.network as 'packages' | 'none' | 'all' | undefined,
  verify: a.verify,
  maxCostUsd: a['max-cost'] ? Number(a['max-cost']) : undefined,
  maxTurns: a['max-turns'] ? Number(a['max-turns']) : undefined,
  components: { checkpoints: oneShot },
});

function newSession(): { session: Session; journal: string } {
  const session = new Session({ ...config, sinks: [consoleSink({ verbose: a.verbose, streamText: true, maxDepth: a.verbose ? undefined : 1 })] });
  const journal = path.join(cwd, '.harness', 'forge-code', `${session.id}.jsonl`);
  session.subscribe(jsonlJournal(journal));
  return { session, journal };
}
let { session, journal } = newSession();

/** The sandbox's egress proxy keeps the process alive until the environment is disposed. */
async function quit(code: number): Promise<never> {
  rl.close();
  await (config.env as { dispose?: () => Promise<void> }).dispose?.().catch(() => {});
  process.exit(code);
}

console.error(`forge-code · ${a.model}${a['base-url'] ? ` @ ${a['base-url']}` : ''} · ${cwd}\n  ${wired.join(' · ')}\n  journal ${path.relative(cwd, journal)}`);
for (const w of warnings) console.error(`  warning: ${w}`);

process.on('SIGINT', () => {
  if (running) {
    session.abort('interrupted by user');
    console.error('\n[interrupted]');
  } else void quit(130);
});

const report = (r: RunResult) => {
  const u = r.usage;
  console.error(`\n[${r.status}${r.reason ? `: ${r.reason}` : ''}] ${r.turns} turns · ${u.inputTokens + (u.cacheReadTokens ?? 0)} in / ${u.outputTokens} out${u.costUsd ? ` · $${u.costUsd.toFixed(3)}` : ''}`);
};

async function send(input: Parameters<Session['run']>[0]): Promise<RunResult> {
  running = true;
  try {
    const r = await session.run(input);
    report(r);
    return r;
  } finally {
    running = false;
  }
}

if (a.resume) {
  const msgs = resumeInput(loadJournal(a.resume, { rootOnly: true }), { tools: config.tools, note: 'Resumed by the user: continue where you left off.', force: true });
  if (msgs) await send(msgs);
  else {
    console.error(`nothing to resume in ${a.resume}`);
    await quit(1);
  }
}

if (oneShot) {
  const r = await send(a.prompt!);
  await quit(r.status === 'completed' ? 0 : 1);
}

while (true) {
  const raw = await ask('\n> ');
  if (raw === null) break; // stdin closed
  const line = raw.trim();
  if (!line) continue;
  if (line.startsWith('/')) {
    const [cmd, arg] = line.slice(1).split(/\s+/, 2);
    if (cmd === 'exit' || cmd === 'quit') break;
    else if (cmd === 'mode' && arg) {
      setPermissionMode(session, arg as PermissionMode);
      console.error(`mode: ${arg}`);
    } else if (cmd === 'todos') console.error(getTodos(session).map((t) => `  [${t.status}] ${t.content}`).join('\n') || '  (none)');
    else if (cmd === 'cost') {
      const ctx = session.contextUsage();
      console.error(`  context ${ctx.tokens}/${ctx.window} tokens (epoch ${ctx.epoch})`);
    } else if (cmd === 'compact') {
      session.requestContextReset('requested by user');
      console.error('  context will be compacted before the next request');
    } else if (cmd === 'clear') {
      ({ session, journal } = newSession());
      console.error(`  new session · journal ${path.relative(cwd, journal)}`);
    } else console.error('  /mode <default|acceptEdits|plan> · /todos · /cost · /compact · /clear · /exit');
    continue;
  }
  await send(line);
}
await quit(0);
