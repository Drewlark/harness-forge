/**
 * Small general-purpose tools that production harnesses ship alongside the big ones.
 *
 *  - `thinkTool()` — Anthropic "think" tool (`{thought}` → "ok"). A scratchpad
 *    step between tool calls for policy-heavy / long tool chains: tau-bench airline
 *    0.370→0.570 with examples, SWE-bench +1.6% (research/01 §2.1 "Anthropic
 *    harness-design posts"). Read-only, no side effects, exempt from repeat detection.
 *  - `sendToUserTool(sink)` — verbatim mid-task delivery to the human (Claude Code's
 *    SendUserMessage pattern): progress, partial results or files while the agent
 *    keeps working. The harness renders it via the callback and emits a
 *    `send_to_user` custom event so journals/UIs capture it.
 *  - `sleepTool({maxMs})` — bounded, abortable wait for polling loops (background
 *    jobs, CI, deploys). Marked `repeatable` so stuck detectors don't flag
 *    identical polling calls (types.ts ToolAnnotations.repeatable).
 *  - `notesTool({file})` — append-only NOTES.md scratchpad in the environment:
 *    "structured note-taking" that survives compaction and context resets
 *    (Anthropic effective context engineering, research/01; research/06 §3.7).
 */
import { s } from '../core/schema.ts';
import type { Tool } from '../core/types.ts';
import { sleep } from '../core/util.ts';
import { defineTool, fail, ok } from '../tools/define.ts';

export function thinkTool(opts: { name?: string; description?: string } = {}): Tool {
  return defineTool<{ thought: string }>({
    name: opts.name ?? 'think',
    description:
      opts.description ??
      'Use the tool to think about something. It will not obtain new information or change anything, but just append the thought to the log. Use it when complex reasoning or some cache memory is needed: e.g. to check collected information against the rules/policy before acting, to plan the next steps after a tool result, or to verify that all requirements are met.',
    inputSchema: s.object({ thought: s.string('A thought to think about.') }),
    annotations: { readOnly: true, parallelSafe: true, idempotent: true, effect: 'none', repeatable: true },
    async execute() {
      return 'ok';
    },
  });
}

export interface UserMessage {
  message: string;
  attachments?: string[];
  status: 'normal' | 'proactive';
  callId: string;
  sessionId: string;
  agentPath: string[];
  ts: number;
}

export type UserMessageSink = (msg: UserMessage) => void | Promise<void>;

/**
 * Deliver a message to the user verbatim while the task continues. The sink is
 * the rendering channel (terminal, chat UI, Slack, notification). The tool
 * returns an acknowledgement — it never waits for a reply (use an ask-human tool for that).
 */
export function sendToUserTool(sink: UserMessageSink, opts: { name?: string; maxChars?: number } = {}): Tool {
  const maxChars = opts.maxChars ?? 20_000;
  return defineTool<{ message: string; attachments?: string[]; status?: 'normal' | 'proactive' }>({
    name: opts.name ?? 'send_to_user',
    description:
      'Send a message directly to the user right now, shown verbatim, while you keep working. Use it for progress updates on long tasks, intermediate results the user asked to see as they arrive, or files worth their attention (attachments are workspace paths). Do not use it to ask questions that block your work, and do not repeat content that will be in your final answer. status "proactive" marks unprompted updates.',
    inputSchema: s.object({
      message: s.string('Markdown text shown to the user exactly as written', { minLength: 1 }),
      attachments: s.optional(s.array(s.string(), 'Workspace file paths to attach')),
      status: s.optional(s.enum(['normal', 'proactive'] as const)),
    }),
    annotations: { readOnly: false, parallelSafe: false, effect: 'at-least-once' },
    async execute({ message, attachments, status }, ctx) {
      if (message.length > maxChars) return fail(`Message is ${message.length} characters, above the ${maxChars}-character limit. Send a shorter summary and attach a file with the details.`);
      const missing: string[] = [];
      for (const a of attachments ?? []) if (!(await ctx.env.exists(ctx.env.resolve(a)))) missing.push(a);
      if (missing.length) return fail(`Attachment(s) not found: ${missing.join(', ')}. Create the file first or remove it from attachments.`);
      const msg: UserMessage = {
        message,
        attachments,
        status: status ?? 'normal',
        callId: ctx.callId,
        sessionId: ctx.session.id,
        agentPath: ctx.session.agentPath,
        ts: Date.now(),
      };
      await sink(msg);
      ctx.session.emit({ type: 'custom', sessionId: ctx.session.id, agentPath: ctx.session.agentPath, ts: msg.ts, name: 'send_to_user', data: msg });
      return ok(`Delivered to user${attachments?.length ? ` with ${attachments.length} attachment(s)` : ''}.`);
    },
  });
}

export function sleepTool(opts: { maxMs?: number; name?: string } = {}): Tool {
  const maxMs = opts.maxMs ?? 60_000;
  return defineTool<{ ms: number; reason?: string }>({
    name: opts.name ?? 'sleep',
    description: `Wait before checking on something again (a background job, CI run, deploy or rate limit). Waits at most ${maxMs} ms per call; call it repeatedly to poll, checking the thing you are waiting for between calls. Prefer event-driven tools when they exist.`,
    inputSchema: s.object({
      ms: s.integer('Milliseconds to wait', { minimum: 0 }),
      reason: s.optional(s.string('What you are waiting for')),
    }),
    annotations: { readOnly: true, parallelSafe: true, idempotent: true, effect: 'none', repeatable: true },
    timeoutMs: maxMs + 5_000,
    async execute({ ms }, ctx) {
      const wait = Math.min(Math.max(0, ms), maxMs);
      const started = Date.now();
      await sleep(wait, ctx.signal);
      const clamped = wait < ms ? ` (clamped from ${ms} ms to the ${maxMs} ms maximum)` : '';
      return ok(`Waited ${Date.now() - started} ms${clamped}.`, { waitedMs: wait });
    },
  });
}

/**
 * Append-only notes file. `append` adds a timestamped entry; `read` returns the
 * file (tail when large). There is deliberately no overwrite: notes are a log
 * that must survive the agent's own mistakes as well as context resets.
 */
export function notesTool(opts: { file?: string; name?: string; maxReadChars?: number; now?: () => Date } = {}): Tool {
  const file = opts.file ?? 'NOTES.md';
  const maxRead = opts.maxReadChars ?? 20_000;
  const now = opts.now ?? (() => new Date());
  return defineTool<{ command: 'append' | 'read'; text?: string; heading?: string }>({
    name: opts.name ?? 'notes',
    description: `Append-only notes file (${file}) that persists across context resets. Use "append" to record progress, decisions, findings, open questions and next steps as you work — especially before long operations, since your context may be reset at any time. Use "read" at the start of a session or after a reset to recover your notes. Entries cannot be edited or deleted; append a correction instead.`,
    inputSchema: s.object({
      command: s.enum(['append', 'read'] as const),
      text: s.optional(s.string('Note text (markdown) for append')),
      heading: s.optional(s.string('Short heading for the entry, e.g. "Progress" or "Decision: use sqlite"')),
    }),
    annotations: { readOnly: false, parallelSafe: false, effect: 'at-least-once' },
    async execute({ command, text, heading }, ctx) {
      const abs = ctx.env.resolve(file);
      const existing = (await ctx.env.exists(abs)) ? await ctx.env.readFile(abs) : '';
      if (command === 'read') {
        if (!existing.trim()) return ok(`(${file} is empty — no notes yet)`);
        if (existing.length <= maxRead) return ok(existing);
        return ok(`[showing the last ${maxRead} of ${existing.length} characters of ${file}]\n${existing.slice(existing.length - maxRead)}`);
      }
      if (!text?.trim()) return fail('append requires non-empty "text".');
      const stamp = now().toISOString();
      const header = existing ? '' : '# Notes\n';
      const entry = `${existing && !existing.endsWith('\n') ? '\n' : ''}\n## ${stamp}${heading ? ` — ${heading.replace(/\n/g, ' ')}` : ''}\n\n${text.trim()}\n`;
      await ctx.env.writeFile(abs, `${header}${existing}${entry}`);
      return ok(`Appended note to ${file} (${stamp}).`, { path: abs, filesChanged: [abs] });
    },
  });
}
