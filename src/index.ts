/**
 * harness-forge public API.
 *
 * Import what you need; everything is tree-shakeable plain modules. Importing
 * this file also registers every built-in component in the registry.
 */

// Core
export * from './core/types.ts';
export { Session, runAgent, startAgent, StopSession, validateTranscript, repairTranscript, type RunHandle } from './core/session.ts';
export { HookBus, hook, matchTool } from './core/hooks.ts';
export { s, validate, formatIssues, extractJson } from './core/schema.ts';
export { newId, textOf, estimateTokens, estimateMessageTokens, costOf, DEFAULT_PRICING, userText } from './core/util.ts';

// Providers
export { AnthropicProvider, anthropicCapabilities } from './providers/anthropic.ts';
export { OpenAICompatibleProvider } from './providers/openai-compatible.ts';
export { ScriptedProvider } from './providers/scripted.ts';
export { retry, fallback, rateLimit, recorder, responseCache, callTimeout, router } from './providers/middleware.ts';

// Environments (core)
export { LocalEnvironment } from './env/local.ts';
export { MemoryEnvironment } from './env/memory.ts';

// Tools
export { defineTool, ok, fail, renameTool, pickTools } from './tools/define.ts';
export { fsTools, readTool, writeTool, editTool, multiEditTool, listTool, applyEdit } from './tools/fs.ts';
export { applyPatchTool, parsePatch, applyPatchToEnv } from './tools/apply-patch.ts';
export { bashTool, backgroundShellTools } from './tools/shell.ts';
export { globTool, grepTool, searchTools } from './tools/search.ts';
export { todoTool, planningPlugin, getTodos } from './tools/todo.ts';

// Prompts
export * as prompts from './prompts/library.ts';

// Autonomy
export * from './autonomy/verifiers.ts';
export { stopGate } from './autonomy/stop-gate.ts';
export { goalTracker, getGoal } from './autonomy/goal.ts';
export { stuckDetector, DEFAULT_LADDER, type RecoveryStep } from './autonomy/stuck.ts';
export { loopJudge } from './autonomy/loop-judge.ts';
export { budgetGovernor, BudgetPool } from './autonomy/budget.ts';
export { autoContinue, emptyTurnGuard } from './autonomy/nudge.ts';
export { editDiagnostics, type EditDiagnosticsOptions } from './autonomy/diagnostics.ts';
export { protectedPaths, killSwitch, steerFile, testRatchet, diffIntegrityVerifier, shellWriteTargets } from './autonomy/integrity.ts';
export { askHumanTool, modelApprover, denyAndContinue, approverChain, DEFAULT_HARD_DENY, DEFAULT_SOFT_DENY } from './autonomy/human.ts';
export { gitCheckpoints, gitCommitAll, gitRollback } from './autonomy/checkpoint.ts';
export { jsonlJournal, loadJournal, resumeInput } from './autonomy/journal.ts';
export { runOuterLoop, markdownTaskSource, featureListTaskSource, defaultEpisodePrompt, type TaskSource } from './autonomy/outer-loop.ts';
export { notifier, consoleChannel, fileChannel, webhookChannel, ntfyChannel, macosChannel } from './autonomy/notify.ts';

// Context
export * from './context/strategies.ts';
export { artifactTracker, getArtifacts } from './context/artifacts.ts';
export { contextProfile, thresholds } from './context/profiles.ts';

// Areas (each has its own index)
export * as env from './env/index.ts';
export * as orchestration from './orchestration/index.ts';
export * as telemetry from './telemetry/index.ts';
export * as evals from './evals/index.ts';

// Compose
import './compose/components-extra.ts';
export * from './compose/spec.ts';
export { buildHarness, describeHarness, createProvider, createEnvironment, registerTool } from './compose/build.ts';
export { BLUEPRINTS, getBlueprint, registerBlueprint, type Blueprint, type BlueprintParams } from './compose/blueprints.ts';
export { registerComponent, getComponent, listComponents, type ComponentDef } from './compose/registry.ts';
export { recommendHarness, specFromRecommendation, type TaskHints } from './compose/recommend.ts';
export { profileFor, PROFILES, type ModelProfile } from './compose/profiles.ts';
export { harnessCard, renderHarnessCards, type HarnessCard } from './compose/harness-card.ts';
export { designHarness, checkDesignedSpec, catalogForPrompt, type DesignOptions, type DesignResult } from './compose/designer.ts';
export { optimizeHarness, applyPatch, type OptimizeOptions, type OptimizeResult } from './evals/optimizer.ts';
export { EXTRA_TOOLS } from './compose/tool-registry.ts';
export * as integrations from './integrations/index.ts';
export * as guardrails from './guardrails/index.ts';
export * as overlays from './overlays/index.ts';
export * as engines from './engines/index.ts';
