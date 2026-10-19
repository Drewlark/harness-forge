/**
 * Model profiles — per-model-family harness tuning.
 *
 * Harness and model are co-trained: OpenAI recommends apply_patch "to match the
 * training distribution" (freeform apply_patch cut failures 35%); opencode and
 * Cline route GPT models to apply_patch and Claude to str_replace-style edits;
 * Claude Code turns TodoWrite off and relaxes read-before-edit for newer models;
 * Anthropic warns prompts written for older models are often too prescriptive
 * for newer ones (research/01 §1, T1, T3, T9). A profile captures those choices
 * so one blueprint can run well across models — and so scaffolding can be
 * removed as models improve.
 */
import type { Effort } from '../core/types.ts';

export interface ModelProfile {
  id: string;
  /** Model id prefixes this profile applies to. */
  match: string[];
  editFormat: 'str_replace' | 'apply_patch' | 'both';
  /** Enforce read-before-edit (staleness detection stays on regardless). */
  readBeforeEdit: boolean;
  /** Offer a todo/plan tool with recitation (helps older/weaker models; noise for the newest). */
  todoTool: boolean;
  /** Offer a `think` tool (useful for models without interleaved thinking). */
  thinkTool: boolean;
  /** Dedicated glob/grep tools vs relying on bash. */
  searchTools: boolean;
  /** Tool-result inline cap before spilling to file. */
  maxResultChars: number;
  /** Default reasoning settings. */
  reasoning?: { effort?: Effort; display?: 'summarized' | 'omitted' };
  /** Terse system-prompt style for models that do better with less instruction. */
  promptStyle: 'concise' | 'standard' | 'explicit';
  /** Extra guidance appended to system prompts for this family. */
  notes?: string;
}

export const PROFILES: ModelProfile[] = [
  {
    id: 'claude-frontier',
    match: ['claude-fable-5', 'claude-mythos-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-sonnet-5'],
    editFormat: 'str_replace',
    readBeforeEdit: true,
    todoTool: false,
    thinkTool: false,
    searchTools: true,
    maxResultChars: 30_000,
    reasoning: { effort: 'high' },
    promptStyle: 'concise',
    notes: 'State goals and constraints; avoid step-by-step scaffolding (over-prescriptive prompts reduce quality on the newest Claude models).',
  },
  {
    id: 'claude',
    match: ['claude-'],
    editFormat: 'str_replace',
    readBeforeEdit: true,
    todoTool: true,
    thinkTool: false,
    searchTools: true,
    maxResultChars: 30_000,
    reasoning: { effort: 'high' },
    promptStyle: 'standard',
  },
  {
    id: 'gpt-codex',
    match: ['gpt-5', 'o3', 'o4', 'codex'],
    editFormat: 'apply_patch',
    readBeforeEdit: false,
    todoTool: true,
    thinkTool: false,
    searchTools: false,
    maxResultChars: 30_000,
    reasoning: { effort: 'high' },
    promptStyle: 'concise',
    notes: 'Use apply_patch for file edits. Prefer short, direct instructions.',
  },
  {
    id: 'gemini',
    match: ['gemini'],
    editFormat: 'str_replace',
    readBeforeEdit: true,
    todoTool: true,
    thinkTool: false,
    searchTools: true,
    maxResultChars: 30_000,
    promptStyle: 'standard',
  },
  {
    id: 'open-weights',
    match: ['qwen', 'llama', 'deepseek', 'mistral', 'mixtral', 'glm', 'kimi', 'gpt-oss', 'gemma', 'phi', 'granite', 'olmo', 'nemotron'],
    editFormat: 'str_replace',
    readBeforeEdit: true,
    todoTool: true,
    thinkTool: true,
    searchTools: true,
    maxResultChars: 20_000,
    promptStyle: 'explicit',
    notes: 'Use exactly one tool call at a time when unsure. Always read a file before editing it.',
  },
  {
    // Fallback for unrecognized models: no reasoning effort, since non-reasoning models
    // (e.g. gpt-4.1, gpt-4o) reject reasoning_effort.
    id: 'generic',
    match: [],
    editFormat: 'str_replace',
    readBeforeEdit: true,
    todoTool: true,
    thinkTool: false,
    searchTools: true,
    maxResultChars: 30_000,
    promptStyle: 'standard',
  },
  {
    id: 'minimal',
    match: [],
    editFormat: 'str_replace',
    readBeforeEdit: false,
    todoTool: false,
    thinkTool: false,
    searchTools: false,
    maxResultChars: 30_000,
    promptStyle: 'concise',
    notes: 'Baseline profile (mini-swe-agent style): bash + file edits only. Use for ablations.',
  },
];

export function profileFor(model: string, override?: string): ModelProfile {
  if (override) {
    const p = PROFILES.find((x) => x.id === override);
    if (!p) throw new Error(`unknown model profile ${override}; known: ${PROFILES.map((x) => x.id).join(', ')}`);
    return p;
  }
  const m = model.toLowerCase();
  return PROFILES.find((p) => p.match.some((prefix) => m.startsWith(prefix) || m.includes(prefix))) ?? PROFILES.find((p) => p.id === 'generic')!;
}
