/**
 * Context strategies — epoch transitions ordered from reversible to lossy.
 *
 *   maskObservations    replace old tool results with restorable placeholders (offloaded to files)
 *   summarizeHistory    LLM summary (fixed schema) + deterministic artifact trail + verbatim user messages
 *   handoffReset        agent writes a handoff note at a warning threshold; fresh epoch seeded from it
 *   slidingWindow       emergency: keep the task + the most recent turns that fit
 *   escalatingContext   composite ladder: mask → summarize → reset (research/06 §3.10)
 *   cacheAwareContext   wrapper: act early when the prompt cache has already expired
 *   anthropicNativeContext  provider-side compaction / tool-result clearing (no client transition)
 *
 * Evidence: observation masking matched LLM summarization at ~half the cost on
 * SWE-bench Verified, while summaries lengthened trajectories 13–15% (JetBrains,
 * arXiv 2508.21433); fresh windows that rediscover state from files can beat
 * compaction (Anthropic prompting guidance); summaries lose the artifact trail,
 * so the harness supplies it (Factory probes).
 *
 * All strategies return an EpochTransition: the session starts a NEW append-only
 * transcript from the seed, so no already-sent message is ever edited. Thinking
 * blocks are stripped from carried-over turns (they are bound to the old prefix).
 */
import type { ContentPart, ContextState, ContextStrategy, EpochTransition, HarnessPlugin, Message, ModelProvider, SessionHandle } from '../core/types.ts';
import { estimateMessageTokens, estimateTokens, stableStringify, textOf, USER_MESSAGES_KEY } from '../core/util.ts';
import { CONTEXT_AWARENESS, HANDOFF_TEMPLATE, SUMMARY_TEMPLATE } from '../prompts/library.ts';
import { clearReadState, markFileSeen } from '../tools/fs.ts';
import { getTodos, renderTodos } from '../tools/todo.ts';
import { getGoal } from '../autonomy/goal.ts';
import { getArtifacts, renderArtifacts } from './artifacts.ts';
import { contextProfile, thresholds, type ContextProfile } from './profiles.ts';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Verbatim user-authored messages (task + steers) across epochs. User messages are the ground truth for intent (Codex keeps them verbatim).
 * The session records them as they enter the transcript (a steer may share a message with tool results or reminders);
 * prompt-kind messages are a fallback for other SessionHandle implementations.
 */
export function collectUserMessages(session: SessionHandle, messages: readonly Message[]): string[] {
  const saved = (session.state.get(USER_MESSAGES_KEY) as string[] | undefined) ?? [];
  const fresh = messages.filter((m) => m.role === 'user' && m.meta?.kind === 'prompt').map((m) => textOf(m.content));
  const all = [...saved];
  for (const f of fresh) if (!all.includes(f)) all.push(f);
  session.state.set(USER_MESSAGES_KEY, all);
  return all;
}

export function stripThinking(m: Message): Message {
  const content = m.content.filter((p) => p.type !== 'thinking');
  return { ...m, content: content.length ? content : [{ type: 'text', text: '(reasoning omitted)' }] };
}

function toolNames(messages: readonly Message[]): Map<string, { name: string; input: unknown }> {
  const map = new Map<string, { name: string; input: unknown }>();
  for (const m of messages) for (const p of m.content) if (p.type === 'tool_call') map.set(p.id, { name: p.name, input: p.input });
  return map;
}

function resultTokens(p: Extract<ContentPart, { type: 'tool_result' }>): number {
  return typeof p.content === 'string' ? estimateTokens(p.content) : p.content.reduce((a, c) => a + (c.type === 'text' ? estimateTokens(c.text) : 1500), 0);
}

export interface SeedOptions {
  summary?: string;
  handoff?: string;
  heading?: string;
  /** Re-read up to N most recently modified files into the seed (Claude Code re-reads 5). */
  rehydrateFiles?: number;
  maxFileTokens?: number;
  maxUserMessageTokens?: number;
}

/** Build the first message of a new epoch: task verbatim + summary/handoff + harness-owned state. */
export async function buildSeed(session: SessionHandle, state: ContextState, opts: SeedOptions): Promise<Message> {
  const users = collectUserMessages(session, state.messages);
  const [task, ...steers] = users;
  const maxUser = opts.maxUserMessageTokens ?? 20_000;
  const keptSteers: string[] = [];
  let budget = maxUser;
  for (let i = steers.length - 1; i >= 0; i--) {
    const t = estimateTokens(steers[i]);
    if (t > budget) break;
    budget -= t;
    keptSteers.unshift(steers[i]);
  }
  const parts: string[] = [];
  parts.push(`<original-task>\n${task ?? '(task unavailable)'}\n</original-task>`);
  if (keptSteers.length) parts.push(`<later-user-messages>\n${keptSteers.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n</later-user-messages>`);
  if (opts.summary) parts.push(`<progress-summary epoch="${state.epoch}">\n${opts.summary}\n</progress-summary>`);
  if (opts.handoff) parts.push(`<handoff-note>\n${opts.handoff}\n</handoff-note>`);

  const harness: string[] = [];
  const artifacts = renderArtifacts(getArtifacts(session), session.config.env.cwd);
  if (artifacts) harness.push(artifacts);
  const todos = getTodos(session);
  if (todos.length) harness.push(`Task list:\n${renderTodos(todos)}`);
  const goal = getGoal(session);
  if (goal) harness.push(`Goal status: ${goal.status} (completion attempts: ${goal.completionAttempts})`);
  if (harness.length) parts.push(`<harness-state note="recorded by the harness, authoritative">\n${harness.join('\n\n')}\n</harness-state>`);

  // Rehydrate recent files; everything else must be re-read before editing.
  const keep: string[] = [];
  if (opts.rehydrateFiles) {
    const recent = [...getArtifacts(session).changed.entries()].sort((a, b) => b[1].lastTurn - a[1].lastTurn).slice(0, opts.rehydrateFiles);
    const env = session.config.env;
    for (const [path] of recent) {
      try {
        const st = await env.stat(path);
        if (!st || st.isDir) continue;
        const text = await env.readFile(path);
        if (estimateTokens(text) > (opts.maxFileTokens ?? 5000)) {
          parts.push(`<file path="${path}" note="too large to include; read it before editing" />`);
          continue;
        }
        parts.push(`<file path="${path}" note="current contents">\n${text}\n</file>`);
        markFileSeen(session, env.resolve(path), st.mtimeMs);
        keep.push(env.resolve(path));
      } catch {
        /* file gone */
      }
    }
  }
  clearReadState(session, keep);

  parts.push(
    opts.heading ??
      `Your context was reset to keep working efficiently (new epoch ${state.epoch + 1}). The material above replaces the earlier conversation. Files not shown above must be re-read before editing. Continue the task from where you left off; do not redo verified work.`,
  );
  return { role: 'user', content: [{ type: 'text', text: parts.join('\n\n') }], meta: { kind: opts.handoff ? 'handoff' : 'summary', source: 'context' } };
}

// ---------------------------------------------------------------------------
// Observation masking
// ---------------------------------------------------------------------------

export interface MaskOptions {
  triggerTokens?: number;
  profile?: Partial<ContextProfile>;
  keepRecentResults?: number;
  minReclaimTokens?: number;
  excludeTools?: string[];
  /** Write masked results to files so they stay restorable. Default true. */
  offload?: boolean;
}

export function maskObservations(opts: MaskOptions = {}): ContextStrategy {
  const keepRecent = opts.keepRecentResults ?? 5;
  const minReclaim = opts.minReclaimTokens ?? 20_000;
  const exclude = new Set(opts.excludeTools ?? ['todo_write', 'update_goal', 'memory', 'skill']);
  return {
    name: 'mask-observations',
    async maybeTransition(state, session) {
      const trigger = opts.triggerTokens ?? thresholds(contextProfile(session.model, state.contextWindow, opts.profile)).mask;
      if (!state.force && state.estimatedTokens < trigger) return null;
      const calls = toolNames(state.messages);
      const positions: Array<{ mi: number; pi: number; tokens: number; callId: string }> = [];
      state.messages.forEach((m, mi) =>
        m.content.forEach((p, pi) => {
          if (p.type !== 'tool_result') return;
          const name = calls.get(p.callId)?.name ?? '';
          if (exclude.has(name)) return;
          if (typeof p.content === 'string' && p.content.startsWith('[cleared')) return;
          positions.push({ mi, pi, tokens: resultTokens(p), callId: p.callId });
        }),
      );
      const candidates = positions.slice(0, Math.max(0, positions.length - keepRecent));
      const reclaim = candidates.reduce((a, c) => a + c.tokens, 0);
      if (reclaim < minReclaim) return null;
      const env = session.config.env;
      const mask = new Map(candidates.map((c) => [`${c.mi}:${c.pi}`, c]));
      const seed: Message[] = [];
      for (let mi = 0; mi < state.messages.length; mi++) {
        const m = stripThinking(state.messages[mi]);
        const content: ContentPart[] = [];
        for (let pi = 0; pi < state.messages[mi].content.length; pi++) {
          const orig = state.messages[mi].content[pi];
          if (orig.type === 'thinking') continue;
          const hit = mask.get(`${mi}:${pi}`);
          if (!hit || orig.type !== 'tool_result') {
            content.push(orig);
            continue;
          }
          const call = calls.get(orig.callId);
          let where = '';
          if (opts.offload ?? true) {
            const path = `.harness/offload/${orig.callId}.txt`;
            try {
              await env.writeFile(path, typeof orig.content === 'string' ? orig.content : JSON.stringify(orig.content));
              where = `; full output saved at ${path}`;
            } catch {
              /* offload is best effort */
            }
          }
          content.push({ ...orig, content: `[cleared to save context: ${call?.name ?? 'tool'}(${stableStringify(call?.input ?? {}).slice(0, 120)}) returned ~${hit.tokens} tokens${where}. Re-run or read it if you need the details.]` });
        }
        seed.push({ ...m, content: content.length ? content : [{ type: 'text', text: '(empty)' }] });
      }
      return { seed, reason: `masked ${candidates.length} old tool results (~${reclaim} tokens)` };
    },
  };
}

// ---------------------------------------------------------------------------
// Summarization
// ---------------------------------------------------------------------------

export interface SummarizeOptions {
  triggerTokens?: number;
  profile?: Partial<ContextProfile>;
  /** Summarizer model/provider (defaults to the session's; same model reuses the prompt cache). */
  model?: string;
  provider?: ModelProvider;
  instructions?: string;
  rehydrateFiles?: number;
  maxFileTokens?: number;
  maxSummaryTokens?: number;
  /** After this many consecutive summarizer failures, fall back to the sliding window. Default 3. */
  maxFailures?: number;
}

export function summarizeHistory(opts: SummarizeOptions = {}): ContextStrategy {
  let failures = 0;
  const fallback = slidingWindow();
  return {
    name: 'summarize',
    async maybeTransition(state, session) {
      const t = thresholds(contextProfile(session.model, state.contextWindow, opts.profile));
      const trigger = opts.triggerTokens ?? t.compact;
      if (!state.force && state.estimatedTokens < trigger) return null;
      if (failures >= (opts.maxFailures ?? 3)) return fallback.maybeTransition(state, session);
      try {
        const summary = await summarize(session, state, opts, t.hard);
        failures = 0;
        const seed = await buildSeed(session, state, { summary, rehydrateFiles: opts.rehydrateFiles ?? 3, maxFileTokens: opts.maxFileTokens });
        return { seed: [seed], reason: `summarized epoch ${state.epoch} (~${state.estimatedTokens} tokens)${state.force ? ` [${state.force}]` : ''}` };
      } catch (e) {
        // An abort is not a summarizer failure: don't fall back to a transition the session will never use.
        if (session.signal.aborted) throw e;
        failures++;
        session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'degraded', data: { kind: 'summarizer-failed', error: (e as Error).message, failures } });
        if (state.force || state.estimatedTokens >= t.hard) return fallback.maybeTransition({ ...state, force: state.force ?? 'hard-limit' }, session);
        return null;
      }
    },
  };
}

async function summarize(session: SessionHandle, state: ContextState, opts: SummarizeOptions, hardLimit: number): Promise<string> {
  const base = session.buildRequest();
  let messages: Message[] = base.messages;
  // If the transcript itself is too large to send, pre-mask old tool results for the summary call only.
  if (state.estimatedTokens > hardLimit * 0.9) {
    messages = messages.map((m, i) =>
      i >= messages.length - 6
        ? m
        : { ...m, content: m.content.map((p) => (p.type === 'tool_result' && resultTokens(p) > 500 ? { ...p, content: '[old tool output omitted for summarization]' } : p)) },
    );
  }
  const instruction = `${SUMMARY_TEMPLATE.text}${opts.instructions ? `\n\nAdditional focus: ${opts.instructions}` : ''}\n\nRespond with TEXT ONLY (do not call any tools), wrapping the summary in <summary></summary>.`;
  const res = await session.generate(
    { ...base, model: opts.model ?? base.model, messages: [...messages, { role: 'user', content: [{ type: 'text', text: instruction }], meta: { kind: 'reminder' } }], maxTokens: opts.maxSummaryTokens ?? 12_000 },
    { purpose: 'summarize', provider: opts.provider },
  );
  const text = textOf(res.content);
  const m = text.match(/<summary>([\s\S]*?)<\/summary>/);
  const out = (m ? m[1] : text).trim();
  if (out.length < 10) throw new Error('summarizer returned an empty summary');
  return out;
}

// ---------------------------------------------------------------------------
// Handoff reset
// ---------------------------------------------------------------------------

export interface HandoffOptions extends SummarizeOptions {
  file?: string;
  /** Ask the agent to write the handoff at this fraction of the trigger. Default 0.85. */
  warnAt?: number;
  /** Turns to wait for the agent to write the note before falling back to an LLM summary. Default 3. */
  graceTurns?: number;
}

/** Returns a context strategy plus the plugin that asks the agent to write its handoff note. */
export function handoffReset(opts: HandoffOptions = {}): { strategy: ContextStrategy; plugin: HarnessPlugin } {
  const file = opts.file ?? '.harness/HANDOFF.md';
  const warnFrac = opts.warnAt ?? 0.85;
  let warnedTurn: number | null = null;
  let warnedAtMs = 0;
  const summarizer = summarizeHistory(opts);

  const triggerFor = (session: SessionHandle, window: number) => opts.triggerTokens ?? thresholds(contextProfile(session.model, window, opts.profile)).compact;

  const plugin: HarnessPlugin = {
    name: 'handoff-reset',
    hooks: [
      {
        event: 'turn.end',
        name: 'handoff:warn',
        priority: 700,
        handler: ({ session }) => {
          const u = session.contextUsage();
          if (warnedTurn !== null || u.tokens < triggerFor(session, u.window) * warnFrac) return;
          warnedTurn = session.turn;
          warnedAtMs = Date.now();
          return { addContext: `Your context will be reset soon. Write a handoff note now to ${file} with the write tool (overwrite it) so a fresh instance can continue seamlessly.\n\n${HANDOFF_TEMPLATE.text}` };
        },
      },
      { event: 'compact.after', name: 'handoff:rearm', tier: 'observer', handler: () => void (warnedTurn = null) },
    ],
  };

  const strategy: ContextStrategy = {
    name: 'handoff-reset',
    async maybeTransition(state, session) {
      const trigger = triggerFor(session, state.contextWindow);
      const env = session.config.env;
      const st = await env.stat(file).catch(() => null);
      const written = !!st && st.mtimeMs >= warnedAtMs && warnedTurn !== null;
      const due = state.force || state.estimatedTokens >= trigger || (written && state.estimatedTokens >= trigger * warnFrac);
      if (!due) return null;
      if (written) {
        const handoff = await env.readFile(file);
        const seed = await buildSeed(session, state, { handoff, rehydrateFiles: opts.rehydrateFiles ?? 0 });
        return { seed: [seed], reason: `handoff reset from ${file}` };
      }
      const graceOver = warnedTurn === null || session.turn - warnedTurn >= (opts.graceTurns ?? 3);
      if (!state.force && !graceOver && state.estimatedTokens < thresholds(contextProfile(session.model, state.contextWindow, opts.profile)).hard) return null;
      const t: EpochTransition | null = await summarizer.maybeTransition({ ...state, force: state.force ?? 'handoff-fallback' }, session);
      if (t) {
        const note = textOf(t.seed[0]?.content ?? []);
        await env.writeFile(file, note).catch(() => {});
      }
      return t;
    },
  };
  return { strategy, plugin };
}

// ---------------------------------------------------------------------------
// Sliding window (emergency)
// ---------------------------------------------------------------------------

export function slidingWindow(opts: { keepTokens?: number; profile?: Partial<ContextProfile> } = {}): ContextStrategy {
  return {
    name: 'sliding-window',
    async maybeTransition(state, session) {
      const t = thresholds(contextProfile(session.model, state.contextWindow, opts.profile));
      if (!state.force && state.estimatedTokens < t.hard) return null;
      const keep = opts.keepTokens ?? Math.floor(t.mask / 2);
      const msgs = state.messages;
      let cut = msgs.length;
      let used = 0;
      while (cut > 0) {
        const tk = estimateMessageTokens([msgs[cut - 1]]);
        if (used + tk > keep) break;
        used += tk;
        cut--;
      }
      // Never start at tool results answering a dropped call; an assistant turn is fine (pure tool loops have no other user messages).
      while (cut < msgs.length && msgs[cut].role === 'user' && msgs[cut].content.some((p) => p.type === 'tool_result')) cut++;
      const tail = msgs.slice(cut).map(stripThinking);
      const seed = await buildSeed(session, state, { heading: `Older context was dropped to fit the window (epoch ${state.epoch + 1}). The most recent turns follow. Re-read files before editing.` });
      if (tail.length && tail[0].role === 'user') {
        // Merge the seed with the first retained user message so roles still alternate cleanly.
        tail[0] = { ...tail[0], content: [...seed.content, ...tail[0].content] };
        return { seed: tail, reason: `sliding window kept ${tail.length} messages (~${used} tokens)` };
      }
      return { seed: [seed, ...tail], reason: `sliding window kept ${tail.length} messages (~${used} tokens)` };
    },
  };
}

// ---------------------------------------------------------------------------
// Composite ladder
// ---------------------------------------------------------------------------

export interface EscalatingOptions {
  profile?: Partial<ContextProfile>;
  mask?: MaskOptions | false;
  summarize?: SummarizeOptions;
  /** Prefer a handoff reset over summarization once this many lossy compactions have happened. Default 2. 0 = always reset. */
  resetAfterCompactions?: number;
  handoff?: HandoffOptions | false;
}

/** mask (reversible) → summarize (lossy) → handoff reset (fresh start) → sliding window (emergency). Returns strategy + plugins to install. */
export function escalatingContext(opts: EscalatingOptions = {}): { strategy: ContextStrategy; plugins: HarnessPlugin[] } {
  const masker = opts.mask === false ? null : maskObservations({ profile: opts.profile, ...opts.mask });
  const summarizer = summarizeHistory({ profile: opts.profile, ...opts.summarize });
  const handoff = opts.handoff === false ? null : handoffReset({ profile: opts.profile, ...opts.summarize, ...(opts.handoff || {}) });
  const emergency = slidingWindow({ profile: opts.profile });
  let lossy = 0;
  let lastTransitionTurn = -10;
  const strategy: ContextStrategy = {
    name: 'escalating',
    async maybeTransition(state, session) {
      const t = thresholds(contextProfile(session.model, state.contextWindow, opts.profile));
      const lossyStep = async (): Promise<EpochTransition | null> => {
        const preferReset = handoff && lossy >= (opts.resetAfterCompactions ?? 2);
        const r = preferReset ? await handoff!.strategy.maybeTransition({ ...state, force: state.force ?? 'escalation' }, session) : await summarizer.maybeTransition({ ...state, force: state.force ?? 'escalation' }, session);
        if (r) lossy++;
        return r ?? emergency.maybeTransition({ ...state, force: 'emergency' }, session);
      };
      if (state.force) return lossyStep();
      if (session.turn - lastTransitionTurn < 2 && state.estimatedTokens < t.hard) return null; // thrash guard
      let r: EpochTransition | null = null;
      if (state.estimatedTokens >= t.compact) {
        if (masker) r = await masker.maybeTransition({ ...state, force: undefined, estimatedTokens: Number.MAX_SAFE_INTEGER }, session);
        // Masking only suffices if it plausibly brings us back under the compaction threshold.
        if (r && estimateMessageTokens(r.seed) > t.compact * 0.9) r = null;
        if (!r) r = await lossyStep();
      } else if (masker && state.estimatedTokens >= t.mask) {
        r = await masker.maybeTransition(state, session);
      }
      if (r) lastTransitionTurn = session.turn;
      return r;
    },
  };
  return { strategy, plugins: handoff ? [handoff.plugin] : [] };
}

// ---------------------------------------------------------------------------
// Prompt-cache-aware timing
// ---------------------------------------------------------------------------

export interface CacheAwareOptions {
  /**
   * Prompt-cache lifetime. Anthropic's default cache entry lives 5 minutes from its last
   * use (1 hour with the extended TTL); OpenAI's automatic cache is evicted after minutes of
   * inactivity. Default 5 minutes.
   */
  ttlMs?: number;
  /** Act early once the context reaches this share of the inner strategy's mask threshold. Default 0.5. */
  earlyFraction?: number;
  profile?: Partial<ContextProfile>;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Wrap a context strategy so that it spends its transitions when they are cheap.
 *
 * Every epoch transition rewrites the request prefix, so the next call pays to write a new
 * cache entry (1.25x input price on Anthropic, 2x for the 1-hour TTL) instead of reading the
 * old one (0.1x). While the cache is warm, compacting early throws that discount away. Once
 * the cache has expired anyway (a long build or test run, a human approval, a slow local
 * model), the prefix will be rewritten at full price on the next call whatever happens, so a
 * reversible step (masking old tool results) costs nothing extra.
 *
 * When the gap since the previous request exceeds `ttlMs` and the context is past
 * `earlyFraction` of the mask threshold, the inner strategy is asked to act as if the mask
 * threshold had been reached. With a warm cache this wrapper changes nothing.
 * Evidence on the economics: Anthropic prompt-caching pricing; the cache-TTL discussion in
 * research/06. Treat the default fraction as a starting point to tune with an ablation.
 */
export function cacheAwareContext(inner: ContextStrategy, opts: CacheAwareOptions = {}): ContextStrategy & { stats: { early: number } } {
  const ttl = opts.ttlMs ?? 5 * 60_000;
  const now = opts.now ?? Date.now;
  let last: number | undefined;
  const stats = { early: 0 };
  return {
    name: `cache-aware(${inner.name})`,
    stats,
    async maybeTransition(state, session) {
      const t = now();
      const idle = last === undefined ? 0 : t - last;
      last = t;
      const coldByTime = idle > ttl;
      if (state.force || !coldByTime) return inner.maybeTransition(state, session);
      const mask = thresholds(contextProfile(session.model, state.contextWindow, opts.profile)).mask;
      if (state.estimatedTokens < mask * (opts.earlyFraction ?? 0.5) || state.estimatedTokens >= mask) return inner.maybeTransition(state, session);
      const r = await inner.maybeTransition({ ...state, estimatedTokens: mask }, session);
      if (!r) return null;
      stats.early++;
      return { ...r, reason: `prompt cache already expired (idle ${Math.round(idle / 1000)} s > ${Math.round(ttl / 1000)} s TTL), so acting early: ${r.reason}` };
    },
  };
}

// ---------------------------------------------------------------------------
// Provider-native + awareness
// ---------------------------------------------------------------------------

/**
 * Anthropic server-side context management. Merge the returned providerOptions into
 * AgentConfig.providerOptions. Compaction blocks come back as opaque parts and are
 * replayed verbatim by the provider adapter. Field shapes per platform docs
 * (compact_20260112: trigger ≥ 50k input tokens; clear_tool_uses_20250919: trigger/keep/clear_at_least).
 */
export function anthropicNativeContext(opts: { compactTriggerTokens?: number; instructions?: string; clearToolUses?: { triggerTokens?: number; keep?: number; clearAtLeastTokens?: number; excludeTools?: string[] } } = {}): { providerOptions: Record<string, unknown> } {
  const edits: unknown[] = [];
  const betas: string[] = [];
  if (opts.clearToolUses) {
    betas.push('context-management-2025-06-27');
    edits.push({
      type: 'clear_tool_uses_20250919',
      trigger: { type: 'input_tokens', value: opts.clearToolUses.triggerTokens ?? 100_000 },
      keep: { type: 'tool_uses', value: opts.clearToolUses.keep ?? 3 },
      ...(opts.clearToolUses.clearAtLeastTokens ? { clear_at_least: { type: 'input_tokens', value: opts.clearToolUses.clearAtLeastTokens } } : {}),
      ...(opts.clearToolUses.excludeTools ? { exclude_tools: opts.clearToolUses.excludeTools } : {}),
    });
  }
  if (opts.compactTriggerTokens !== 0) {
    betas.push('compact-2026-01-12');
    edits.push({ type: 'compact_20260112', trigger: { type: 'input_tokens', value: Math.max(50_000, opts.compactTriggerTokens ?? 150_000) }, ...(opts.instructions ? { instructions: opts.instructions } : {}) });
  }
  return { providerOptions: { betas, context_management: { edits } } };
}

/** Tell the model its context is managed so it doesn't wrap up early ("context anxiety"). */
export function contextAwareness(): HarnessPlugin {
  return { name: 'context-awareness', systemSections: [{ id: 'context-awareness', order: 120, text: CONTEXT_AWARENESS.text }] };
}
