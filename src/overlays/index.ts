/**
 * Overlays — deliver a harness through an existing production agent (Claude Code, Codex CLI) as
 * generated hooks, subagents, skills, instructions, permissions and outer-loop scripts.
 * See spec.ts (OverlaySpec), claude-code/generate.ts, codex/generate.ts, presets.ts.
 */
export * from './spec.ts';
export { generateClaudeCodeOverlay, planClaudeCodeOverlay, removeClaudeCodeOverlay, planRemoveClaudeCodeOverlay, claudeHookRegistrations, renderSubagent, renderSkill, type OverlayManifest } from './claude-code/generate.ts';
export { renderRalphScript, renderEpisodePrompt, renderPlanTemplate, requiredStopBlockCap } from './claude-code/ralph.ts';
export { generateCodexOverlay, planCodexOverlay, removeCodexOverlay, codexHookRegistrations, renderCodexConfig } from './codex/generate.ts';
export { renderCodexLoop } from './codex/loop.ts';
export { overlaySpecFromHarnessSpec } from './from-harness-spec.ts';
export * from './presets.ts';
