/**
 * Context profiles — per-model token budgets for context management.
 *
 * Advertised windows overstate usable context: RULER found only half of models
 * hold up at 32K, Chroma measured degradation in all 18 models tested, and
 * production "pre-rot" budgets range from ~30K (JetBrains experiments) to
 * 128–200K (Manus) to ~967K (Claude Code default on 1M models). So the budget
 * is profile data, set per model and ideally tuned by evals (research/06 §1.5, §6.3).
 */

export interface ContextProfile {
  /** Model id prefix this profile applies to. */
  match: string;
  /** Advertised context window. */
  window: number;
  /** Effective working budget before quality degrades ("pre-rot" limit). */
  preRotTokens: number;
  /** Start reversible reduction (masking) at this fraction of preRotTokens. */
  maskAt: number;
  /** Start lossy reduction (summary / reset) at this fraction of preRotTokens. */
  compactAt: number;
  /** Never exceed this fraction of the window (leave room for output + summary). */
  hardAt: number;
}

export const DEFAULT_PROFILES: ContextProfile[] = [
  { match: 'claude-fable-5', window: 1_000_000, preRotTokens: 400_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-mythos-5', window: 1_000_000, preRotTokens: 400_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-opus-5', window: 1_000_000, preRotTokens: 300_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-opus-4-6', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-opus-4-7', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-opus-4-8', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-opus-4', window: 200_000, preRotTokens: 120_000, maskAt: 0.6, compactAt: 1, hardAt: 0.85 },
  { match: 'claude-sonnet-5', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-sonnet-4-6', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-sonnet', window: 200_000, preRotTokens: 120_000, maskAt: 0.6, compactAt: 1, hardAt: 0.85 },
  { match: 'claude-haiku-5', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
  { match: 'claude-haiku', window: 200_000, preRotTokens: 120_000, maskAt: 0.6, compactAt: 1, hardAt: 0.85 },
  { match: 'gpt-5', window: 400_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.85 },
  { match: 'gemini', window: 1_000_000, preRotTokens: 200_000, maskAt: 0.6, compactAt: 1, hardAt: 0.9 },
];

export function contextProfile(model: string, window?: number, overrides: Partial<ContextProfile> = {}): ContextProfile {
  const found = [...DEFAULT_PROFILES].sort((a, b) => b.match.length - a.match.length).find((p) => model.startsWith(p.match));
  const w = window ?? found?.window ?? 200_000;
  const base: ContextProfile = found ?? { match: model, window: w, preRotTokens: Math.min(Math.floor(w * 0.6), 160_000), maskAt: 0.6, compactAt: 1, hardAt: 0.85 };
  const merged = { ...base, window: w, ...overrides };
  merged.preRotTokens = Math.min(merged.preRotTokens, Math.floor(merged.window * merged.hardAt));
  return merged;
}

export function thresholds(p: ContextProfile): { mask: number; compact: number; hard: number } {
  return { mask: Math.floor(p.preRotTokens * p.maskAt), compact: Math.floor(p.preRotTokens * p.compactAt), hard: Math.floor(p.window * p.hardAt) };
}
