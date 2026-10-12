/**
 * The OpenRouter API key, kept away from the agents under test (shared by the experiment runners).
 *
 * The agents run shell commands on this machine, so a runner calls `isolateApiKey()` first: if the
 * key is in its environment, it re-executes itself without it and hands the key over on stdin.
 * The key then lives only in this module. `redact()` removes it (raw, reversed, hex, base64) from
 * anything the runner writes. A determined agent could still look for it in other processes on
 * the machine; the protocols list this.
 */
import { spawn } from 'node:child_process';

const KEY_ON_STDIN = 'HF_BENCH_KEY_ON_STDIN';
export const PLACEHOLDER_KEY = 'supplied-by-network-secret';

let key: string | undefined;
let keyVariants: string[] = [];

/** Strings the key could appear as in a transcript: raw, reversed, hex, and base64/base64url at each alignment. */
export function variantsOf(k: string): string[] {
  const out = new Set<string>([k, [...k].reverse().join(''), Buffer.from(k).toString('hex')]);
  for (let pad = 0; pad < 3; pad++) {
    // Keep the core that is the same whatever surrounds the key: drop 4 characters at each end.
    const core = Buffer.concat([Buffer.alloc(pad), Buffer.from(k)]).toString('base64').slice(4, -4);
    out.add(core);
    out.add(core.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  return [...out].filter((s) => s.length >= 12);
}

function setApiKey(k: string): string {
  key = k;
  keyVariants = k !== PLACEHOLDER_KEY && k.length >= 12 ? variantsOf(k) : [];
  return k;
}

/** The key, once taken or received. */
export const apiKey = (): string | undefined => key;

/** Take the key out of process.env, which the agents' shell commands inherit. */
export function takeApiKey(): string {
  const k = process.env.OPENROUTER_API_KEY || PLACEHOLDER_KEY;
  delete process.env.OPENROUTER_API_KEY;
  return setApiKey(k);
}

/** Remove every known encoding of the key. */
export function redact(text: string): string {
  let out = text;
  for (const v of keyVariants) out = out.split(v).join('[REDACTED]');
  return out;
}

export const containsKey = (text: string) => keyVariants.some((v) => text.includes(v));

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

/** Run this script again without the key in its environment, handing the key over on stdin. */
function reexecWithoutKey(k: string): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, [KEY_ON_STDIN]: '1' };
  delete env.OPENROUTER_API_KEY;
  const child = spawn(process.execPath, process.argv.slice(1), { env, stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.end(k);
  return new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
}

/**
 * Call first in a runner's main(). Returns true if this process re-executed itself and the child
 * has already done the work (the caller should return); exit code is set.
 * Runs whenever a key is present, also with `dry`, so the handling can be tested offline.
 */
export async function isolateApiKey(o: { dry?: boolean }): Promise<boolean> {
  if (o.dry && !process.env.OPENROUTER_API_KEY && !process.env[KEY_ON_STDIN]) return false;
  if (process.env[KEY_ON_STDIN]) {
    delete process.env[KEY_ON_STDIN];
    setApiKey((await readStdin()) || PLACEHOLDER_KEY);
    return false;
  }
  if (process.env.OPENROUTER_API_KEY) {
    const k = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    process.exitCode = await reexecWithoutKey(k);
    return true;
  }
  console.log('OPENROUTER_API_KEY is not set; assuming a network secret supplies the key for openrouter.ai.');
  setApiKey(PLACEHOLDER_KEY);
  return false;
}
