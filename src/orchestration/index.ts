/**
 * Orchestration: subagents, composable topologies, topology selection, and
 * peer-team task boards.
 *
 * Start from `recommendTopology` / `selectTopology`. The evidence default is a
 * single agent with a strong harness (research/08 §1, §4). Reach for a
 * multi-agent shape only when the task profile has the structure that shape
 * needs, and validate it against the single agent at matched cost.
 */
export * from './runner.ts';
export * from './subagent.ts';
export * from './topologies.ts';
export * from './selection.ts';
export * from './refinement.ts';
export * from './selector.ts';
export * from './teams.ts';
