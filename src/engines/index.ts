/**
 * Engines — drive headless agent CLIs (`claude -p`, `codex exec`) as episode runners that emit
 * harness-forge AgentEvents and RunResults, plus an outer loop that uses them.
 */
export { spawnLines, type CliRunner, type CliRunOptions, type ProcessExit } from './process.ts';
export { ClaudeCodeEngine, claudeCodeRunner, ClaudeStreamParser, parseClaudeStreamJson, buildClaudeArgs, mapClaudeResult, type ClaudeCodeEngineOptions } from './claude-code.ts';
export { CodexEngine, codexRunner, CodexJsonParser, parseCodexJsonl, buildCodexArgs, type CodexEngineOptions } from './codex.ts';
export { runCliOuterLoop, recordEpisodeUsage, type CliOuterLoopOptions } from './outer-loop-cli.ts';
