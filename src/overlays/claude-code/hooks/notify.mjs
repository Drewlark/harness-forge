#!/usr/bin/env node
/**
 * harness-forge notify — Notification / SessionEnd / StopFailure hook: wake a human only when it matters.
 * (Registering it on Stop works too, but Stop also fires for every stop a gate refuses.)
 *
 * Overlay twin of src/autonomy/notify.ts. Channels: macOS Notification Center (osascript),
 * webhook (Slack-compatible JSON `text` + the full record), ntfy-style push, or a JSONL file.
 * Level: `needs_human` when stop-gate / goal-continue wrote NEEDS_HUMAN entries since the last
 * notification or Claude asks for permission/input; `error` on StopFailure; `done` on Stop /
 * SessionEnd; `info` otherwise. Research/02 §P13.8 lists when to actually wake someone.
 *
 * Never blocks and never fails the agent (webhook timeout 5 s). Also accepts Codex's legacy
 * `notify` calling convention (event JSON as the last argv entry).
 * Config: `notify: { channels: [{type:'macos'}|{type:'webhook',url,headers?}|{type:'ntfy',url}|{type:'file',path}],
 *   minLevel?='done', title? }`. Env: HFORGE_NOTIFY_WEBHOOK, HFORGE_NOTIFY_FILE, HFORGE_NOTIFY_MACOS=1.
 */
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { lastAssistantText, readState, runHook, writeState } from './_lib.mjs';

const RANK = { info: 0, done: 1, warn: 2, error: 3, needs_human: 4 };

await runHook('notify', async (ctx) => {
  const n = ctx.cfg.notify ?? {};
  const channels = n.channels ?? [];
  if (!channels.length) return;
  const input = ctx.input;
  const st = readState(ctx, 'notify', { needsHumanSize: 0 });
  const nhFile = path.join(ctx.stateDir, 'NEEDS_HUMAN.md');
  const nhSize = existsSync(nhFile) ? statSync(nhFile).size : 0;
  const newEscalation = nhSize > st.needsHumanSize;
  st.needsHumanSize = nhSize;

  const event = ctx.event || input.type || 'Notification';
  let level = 'info';
  let body = '';
  if (event === 'Notification') {
    body = String(input.message ?? '');
    level = /permission|input|waiting|idle/i.test(`${input.notification_type ?? ''} ${body}`) ? 'needs_human' : 'info';
  } else if (event === 'StopFailure') {
    level = 'error';
    body = `Run failed: ${input.error ?? input.error_type ?? 'unknown error'}`;
  } else if (event === 'Stop' || event === 'SessionEnd' || event === 'agent-turn-complete') {
    level = 'done';
    body = (lastAssistantText(input) || String(input['last-assistant-message'] ?? '')).slice(-1500) || `${event}`;
  } else body = JSON.stringify(input).slice(0, 1000);
  if (newEscalation) {
    level = 'needs_human';
    body = `Human attention needed — see ${path.relative(ctx.projectDir, nhFile)}.\n\n${body}`;
  }
  writeState(ctx, 'notify', st);
  if (RANK[level] < RANK[n.minLevel ?? 'done']) return;

  const title = `${n.title ?? ctx.cfg.name ?? 'harness-forge'}: ${level === 'done' ? 'finished' : level}`;
  const record = { level, title, body, ts: new Date().toISOString(), sessionId: input.session_id ?? null, event, project: ctx.projectDir };
  await Promise.all(
    channels.map(async (c) => {
      try {
        if (c.type === 'file') {
          const f = path.resolve(ctx.projectDir, c.path);
          mkdirSync(path.dirname(f), { recursive: true });
          appendFileSync(f, JSON.stringify(record) + '\n');
        } else if (c.type === 'webhook' || c.type === 'ntfy') {
          const ac = new AbortController();
          const t = setTimeout(() => ac.abort(), 5000);
          const init =
            c.type === 'ntfy'
              ? { method: 'POST', headers: { Title: title, Priority: level === 'needs_human' || level === 'error' ? 'high' : 'default' }, body: body.slice(0, 3000) }
              : { method: 'POST', headers: { 'content-type': 'application/json', ...(c.headers ?? {}) }, body: JSON.stringify({ text: `*${title}*\n${body}`, ...record }) };
          await fetch(c.url, { ...init, signal: ac.signal }).catch(() => {});
          clearTimeout(t);
        } else if (c.type === 'macos' && process.platform === 'darwin') {
          const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 240);
          await new Promise((resolve) => {
            const p = spawn('osascript', ['-e', `display notification "${esc(body)}" with title "${esc(title)}"`], { stdio: 'ignore' });
            p.on('close', resolve);
            p.on('error', resolve);
          });
        }
      } catch {}
    }),
  );
  return { suppressOutput: true };
});
