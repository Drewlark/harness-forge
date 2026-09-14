/**
 * Notifications — wake a human only when it matters.
 *
 * Levels: info < done < warn < error < needs_human. Channels are plain async
 * functions so any transport (Slack webhook, ntfy, email relay, macOS
 * notification center, a file) plugs in.
 */
import { appendFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import type { AgentEvent, HarnessPlugin, RunResult } from '../core/types.ts';

export type NotifyLevel = 'info' | 'done' | 'warn' | 'error' | 'needs_human';
export interface Notification {
  level: NotifyLevel;
  title: string;
  body: string;
  ts: number;
  sessionId?: string;
}
export type NotifyChannel = (n: Notification) => Promise<void>;

const RANK: Record<NotifyLevel, number> = { info: 0, done: 1, warn: 2, error: 3, needs_human: 4 };

export const consoleChannel = (): NotifyChannel => async (n) => {
  process.stderr.write(`\n[${n.level.toUpperCase()}] ${n.title}\n${n.body}\n`);
};

export const fileChannel =
  (file: string): NotifyChannel =>
  async (n) => {
    await appendFile(file, JSON.stringify(n) + '\n');
  };

/** POST JSON to a webhook (Slack-compatible `text` field included). */
export const webhookChannel =
  (url: string, headers: Record<string, string> = {}): NotifyChannel =>
  async (n) => {
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ text: `*${n.title}*\n${n.body}`, ...n }) }).catch(() => {});
  };

/** ntfy.sh style push (phone notifications). */
export const ntfyChannel =
  (topicUrl: string): NotifyChannel =>
  async (n) => {
    await fetch(topicUrl, { method: 'POST', headers: { Title: n.title, Priority: n.level === 'needs_human' || n.level === 'error' ? 'high' : 'default' }, body: n.body.slice(0, 3000) }).catch(() => {});
  };

export const macosChannel = (): NotifyChannel => async (n) => {
  if (process.platform !== 'darwin') return;
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 240);
  await new Promise<void>((resolve) => {
    const p = spawn('osascript', ['-e', `display notification "${esc(n.body)}" with title "${esc(n.title)}"`], { stdio: 'ignore' });
    p.on('close', () => resolve());
    p.on('error', () => resolve());
  });
};

export function summarizeRun(r: RunResult): string {
  return `status=${r.status}${r.reason ? ` (${r.reason})` : ''}; turns=${r.turns}; epochs=${r.epochs}; cost=$${r.usage.costUsd.toFixed(2)}; tools=${r.usage.toolCalls}; ${(r.durationMs / 60000).toFixed(1)} min`;
}

export interface NotifierOptions {
  channels: NotifyChannel[];
  minLevel?: NotifyLevel;
  /** Notify when the session ends (level derived from status). Default true. */
  onEnd?: boolean;
  title?: string;
}

export function notifier(opts: NotifierOptions): HarnessPlugin {
  const min = RANK[opts.minLevel ?? 'done'];
  const send = async (n: Notification) => {
    if (RANK[n.level] < min) return;
    await Promise.all(opts.channels.map((c) => c(n).catch(() => {})));
  };
  return {
    name: 'notifier',
    setup(session) {
      session.subscribe((e: AgentEvent) => {
        if (e.type === 'custom' && e.name === 'notify') {
          const d = e.data as { level?: NotifyLevel; message?: string };
          void send({ level: d.level ?? 'info', title: opts.title ?? `agent ${session.agentName}`, body: d.message ?? '', ts: e.ts, sessionId: e.sessionId });
        }
      });
    },
    hooks: [
      {
        event: 'notify',
        name: 'notifier',
        tier: 'observer',
        handler: async ({ payload, session }) => void (await send({ level: payload.level, title: opts.title ?? `agent ${session.agentName}`, body: payload.message, ts: Date.now(), sessionId: session.id })),
      },
      {
        event: 'session.end',
        name: 'notifier:end',
        tier: 'observer',
        handler: async ({ payload, session }) => {
          if (opts.onEnd === false || session.depth > 0) return;
          const r = payload.result;
          const level: NotifyLevel = r.status === 'completed' ? 'done' : r.status === 'blocked' || r.status === 'stuck' || r.status === 'unverified' ? 'needs_human' : r.status === 'error' ? 'error' : 'warn';
          await send({ level, title: `${opts.title ?? session.agentName}: ${r.status}`, body: `${summarizeRun(r)}\n\n${r.finalText.slice(0, 1500)}`, ts: Date.now(), sessionId: session.id });
        },
      },
    ],
  };
}
