/**
 * Guardrails — deterministic policy, prompt-injection defenses and hook compatibility.
 *
 * Suggested layering on `tool.call` (policy tier, lower priority runs first):
 *   2  Claude-format PreToolUse command hooks (their updatedInput is re-checked below)
 *   5  permissionRules        forbid/deny/ask/allow rules, modes, critical-path breaker
 *   8  toolPinning            MCP rug-pull / poisoning guard
 *  15  dangerousCommandGuard  auto-mode block catalog over parsed shell commands
 *  30  ruleOfTwo              lethal-trifecta capability gate
 *  40  planFreeze             plan-then-execute conformance
 *  90  actionMonitor          model-based suspicion scoring (reasoning-blind)
 * Plus transforms on `tool.result` (spotlighting 650, secret redaction 750) and
 * `model.response` (redaction 750). None of these are a sandbox; see research/07 §4.5.
 */
export * from './shell.ts';
export { gitParts, isReadOnlyCommand, readTargetsOf, writeTargetsOf, SECRET_PATH } from './shell-labels.ts';
export * from './paths.ts';
export * from './ledger.ts';
export * from './rules.ts';
export * from './dangerous.ts';
export * from './secrets.ts';
export * from './taint.ts';
export * from './quarantine.ts';
export * from './mcp-pinning.ts';
export * from './command-hooks.ts';
export * from './monitor.ts';
