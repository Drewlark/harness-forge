/**
 * Experiment 3 arms (bench/exp3/PROTOCOL.md). Each arm is a harness used the way it ships, with
 * the same model, the same model settings and the same limits:
 *
 *   M  mini-swe-agent   v2.4.6, its own `mini` prompts, bash tool, local environment
 *                       (run by mini_swe_agent.py, not by this file)
 *   A  hf-minimal       harness-forge's `minimal` blueprint: read/write/edit/bash, no scaffolding
 *   F  hf-autonomous    harness-forge's `autonomous-coding` blueprint, configured as its docs say:
 *                       verify = `node test.mjs`, protect = test.mjs
 *   E  hf-autonomous    F with the goal tracker's completion audit turned off (stage 2 control:
 *      -noaudit         F minus the one behavioral change made in stage 2)
 *
 * Changes to the blueprints, the same for A and F, and why:
 *   - model: OpenRouter through the OpenAI-compatible provider, and no `effort` (the autonomous
 *     blueprint asks for high reasoning effort; that is a model setting, and M and A use the
 *     provider default, so F does too);
 *   - environment: `local` in the task's temp directory, as for M (`auto` would pick a sandbox
 *     that some machines lack);
 *   - limits and journal from the runner; console output off.
 */
import { getBlueprint } from '../../src/compose/blueprints.ts';
import type { HarnessSpec } from '../../src/compose/spec.ts';

export type Arm3 = 'M' | 'A' | 'F' | 'E';
export const ARMS3: Arm3[] = ['M', 'A', 'F'];
export const ARM3_NAMES: Record<Arm3, string> = { M: 'mini-swe-agent', A: 'hf-minimal', F: 'hf-autonomous', E: 'hf-autonomous-noaudit' };

export interface Arm3Params {
  model: string;
  cwd: string;
  journal?: string;
  maxTurns: number;
  maxCostUsd: number;
  maxMinutes: number;
}

export const TEST_COMMAND = 'node test.mjs';

export function arm3Spec(arm: Exclude<Arm3, 'M'>, p: Arm3Params): HarnessSpec {
  const params = {
    cwd: p.cwd,
    maxTurns: p.maxTurns,
    maxCostUsd: p.maxCostUsd,
    maxWallClockMinutes: p.maxMinutes,
    journal: p.journal,
    ...(arm === 'A' ? {} : { verify: [TEST_COMMAND], protect: ['test.mjs'] }),
  };
  const spec = getBlueprint(arm === 'A' ? 'minimal' : 'autonomous-coding').build(params);
  if (arm === 'E') spec.components = spec.components.map((c) => (c.use === 'autonomy/goal' ? { ...c, with: { ...c.with, auditBeforeAccept: false } } : c));
  return {
    ...spec,
    name: `exp3-${ARM3_NAMES[arm]}`,
    model: { ...spec.model, provider: 'openai-compatible', model: p.model, baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', effort: undefined },
    environment: { ...spec.environment, kind: 'local', cwd: p.cwd },
    // As run: the budget brief (limits.announce) did not exist yet.
    ...(spec.limits ? { limits: { ...spec.limits, announce: false } } : {}),
    // maxTurns is enforced twice on purpose: limits.maxTurns (the blueprint's budget, which warns
    // as it nears) and the session's hard cap, so no arm can exceed it.
    maxTurns: p.maxTurns,
    telemetry: { ...spec.telemetry, journal: p.journal, console: false },
  };
}
