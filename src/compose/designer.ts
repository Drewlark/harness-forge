/**
 * designHarness — an LLM harness designer that turns a task description into a
 * validated HarnessSpec, using the live component catalog.
 *
 * Pipeline: heuristic recommendation (prior) → LLM refinement with the full
 * catalog (components, blueprints, snippets, spec schema, design principles)
 * → validation (spec schema, known components/snippets/tools, buildability)
 * → repair loop with concrete errors. The output is a plain spec plus a
 * rationale, so a human or the skill can audit it before anything runs.
 */
import { extractJson } from '../core/schema.ts';
import type { ModelProvider } from '../core/types.ts';
import { textOf } from '../core/util.ts';
import { ALL_SNIPPETS } from '../prompts/library.ts';
import { BLUEPRINTS, getBlueprint, type BlueprintParams } from './blueprints.ts';
import { EXTRA_TOOLS } from './tool-registry.ts';
import { listComponents } from './registry.ts';
import { recommendHarness, type Recommendation, type TaskHints } from './recommend.ts';
import { validateSpec, type HarnessSpec } from './spec.ts';

export interface DesignOptions {
  provider: ModelProvider;
  model: string;
  hints?: TaskHints;
  params?: BlueprintParams;
  /** Short description of the target repo/environment (languages, test commands, layout). */
  context?: string;
  maxRepairs?: number;
  maxTokens?: number;
}

export interface DesignResult {
  spec: HarnessSpec;
  rationale: string;
  recommendation: Recommendation;
  attempts: number;
  problems: string[];
}

export const DESIGN_PRINCIPLES = `Design principles (evidence-based):
1. Verification is the spine: define how completion is proven (commands > file checks > fresh-context rubric judge). Unattended runs without verifiers are not acceptable.
2. Start from the smallest harness that handles the task's real failure modes; every component must be justified by the task profile (components encode assumptions about model weaknesses and cost tokens).
3. Single writer by default. Use subagents only for wide read-only work, independent review, or isolated worktree workers.
4. Long horizons: state on disk (plan/spec files), fresh-context episodes (outerLoop) or escalating context; never one giant context.
5. No human present: autonomous framing, auto-continue, goal tracking with blocked/impossible exits, stuck detection, budgets, operator controls.
6. Safety is structural: sandboxed environment (auto), network none unless needed, protected verification assets, deny-by-default approvals for risky actions; untrusted inputs + side effects need rule-of-two/quarantine.
7. Always set limits (maxCostUsd, maxWallClockMinutes) for unattended runs.`;

export function catalogForPrompt(): string {
  const comps = listComponents()
    .map((c) => `- ${c.name} [${c.category}, overhead ${c.overhead}]: ${c.summary} USE WHEN: ${c.whenToUse}${c.avoidWhen ? ` AVOID WHEN: ${c.avoidWhen}` : ''}${c.options ? ` OPTIONS: ${Object.entries(c.options).map(([k, v]) => `${k}${v ? `=${v}` : ''}`).join('; ')}` : ''}`)
    .join('\n');
  const bps = BLUEPRINTS.map((b) => `- ${b.name}: ${b.summary} (topology: ${b.topology})`).join('\n');
  const snippets = ALL_SNIPPETS.map((s) => `- ${s.id}`).join('\n');
  return `<components>\n${comps}\n</components>\n\n<blueprints>\n${bps}\n</blueprints>\n\n<prompt-snippets>\n${snippets}\n</prompt-snippets>\n\n<tools-addable>\n${Object.keys(EXTRA_TOOLS).join(', ')}\n</tools-addable>`;
}

const SPEC_SHAPE = `HarnessSpec JSON shape:
{
  "name": string, "description"?: string, "blueprint"?: string,
  "model": { "provider": "anthropic"|"openai-compatible", "model": string, "effort"?: "low"|"medium"|"high"|"xhigh"|"max", "utilityModel"?: string, "baseURL"?: string, "apiKeyEnv"?: string },
  "environment": { "kind": "auto"|"local"|"seatbelt"|"bwrap"|"docker"|"worktree"|"memory", "cwd"?: string, "network"?: "none"|"all"|{"allow": string[]}, "writable"?: string[] },
  "tools": { "preset": "coding"|"readonly"|"research"|"minimal"|"none", "add"?: string[], "remove"?: string[] },
  "system"?: string, "prompts"?: string[],
  "verifiers"?: Array<{"name", "command"} | {"name", "judge": {"rubric", "threshold"?}} | {"name", "files": {"mustExist"?, "mustNotExist"?, "contains"?: [{"path","pattern"}]}} | {"name", "todos": true} | {"name", "diffIntegrity": true}>,
  "components": Array<{ "use": string, "with"?: object }>,
  "context"?: { "strategy": "none"|"mask"|"summarize"|"handoff"|"escalating"|"sliding"|"anthropic-native", "with"?: object },
  "permissions"?: { "mode": "autonomous"|"interactive"|"plan"|"bypass", "approver"?: "deny"|"model", "rules"?: {"allow"?, "ask"?, "deny"?, "forbid"?: string[]} },
  "limits"?: { "maxCostUsd"?, "maxWallClockMinutes"?, "maxTurns"?, "maxToolCalls"?, "maxTokens"? },
  "telemetry"?: { "journal"?: string, "console"?: boolean },
  "outerLoop"?: { "tasks": {"markdown": path}|{"features": path}|{"objective": true}, "maxEpisodes"?, "parkAfter"?, "maxConsecutiveFailures"?, "taskVerifiers"?: [verifier names], "goalVerifiers"?: [names], "integrity"?: [names], "git"?: {"commit"?, "rollbackOnIntegrityFailure"?, "tagGreen"?}, "killFile"?, "promptFiles"?: {"plan", "specs"?, "ops"?} },
  "maxTurns"?: number
}`;

export function checkDesignedSpec(spec: HarnessSpec): string[] {
  const problems = validateSpec(spec);
  const known = new Set(listComponents().map((c) => c.name));
  for (const c of spec.components ?? []) if (!known.has(c.use)) problems.push(`unknown component "${c.use}"`);
  const snippetIds = new Set(ALL_SNIPPETS.map((s) => s.id));
  for (const p of spec.prompts ?? []) if (!snippetIds.has(p)) problems.push(`unknown prompt snippet "${p}"`);
  for (const t of spec.tools?.add ?? []) if (!(t in EXTRA_TOOLS)) problems.push(`unknown tool "${t}" in tools.add`);
  const verifierNames = new Set((spec.verifiers ?? []).map((v) => v.name));
  for (const c of spec.components ?? []) {
    const names = (c.with as { verifiers?: string[] } | undefined)?.verifiers;
    for (const n of names ?? []) if (!verifierNames.has(n)) problems.push(`component ${c.use} references unknown verifier "${n}"`);
  }
  const unattended = !spec.permissions || spec.permissions.mode !== 'interactive';
  if (unattended && !(spec.limits?.maxCostUsd || spec.limits?.maxWallClockMinutes)) problems.push('unattended harness must set limits.maxCostUsd or limits.maxWallClockMinutes');
  if (unattended && !(spec.verifiers?.length) && !(spec.tools.preset === 'readonly')) problems.push('unattended harness that can modify things must define at least one verifier');
  return problems;
}

export async function designHarness(task: string, opts: DesignOptions): Promise<DesignResult> {
  const recommendation = recommendHarness(task, opts.hints ?? {}, opts.params ?? {});
  let base = getBlueprint(recommendation.blueprint).build({ ...recommendation.params, ...opts.params });
  const system = `You are an expert agent-harness architect. You design the harness an autonomous AI agent needs for a specific task, using ONLY the components, blueprints, prompt snippets and tools listed in the catalog. Output valid JSON only.\n\n${DESIGN_PRINCIPLES}\n\n${SPEC_SHAPE}`;
  const userText = [
    `<task>\n${task}\n</task>`,
    opts.hints && Object.keys(opts.hints).length ? `<hints>\n${JSON.stringify(opts.hints, null, 2)}\n</hints>` : '',
    opts.context ? `<environment-context>\n${opts.context}\n</environment-context>` : '',
    `<heuristic-recommendation>\nblueprint: ${recommendation.blueprint}\nrationale:\n${recommendation.rationale.map((r) => `- ${r}`).join('\n')}\nwarnings:\n${recommendation.warnings.map((w) => `- ${w}`).join('\n') || '- none'}\n</heuristic-recommendation>`,
    `<starting-spec>\n${JSON.stringify(base, null, 2)}\n</starting-spec>`,
    catalogForPrompt(),
    'Refine the starting spec for this exact task: remove components the task does not need, add ones its risks require, set concrete verifiers (use real commands from the environment context when available), limits, environment/network and permissions. Respond with JSON: {"rationale": "<why this shape, tied to the task>", "spec": <HarnessSpec>}.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const messages: Array<{ role: 'user' | 'assistant'; content: Array<{ type: 'text'; text: string }> }> = [{ role: 'user', content: [{ type: 'text', text: userText }] }];
  let problems: string[] = [];
  let rationale = '';
  const maxRepairs = opts.maxRepairs ?? 2;
  for (let attempt = 1; attempt <= maxRepairs + 1; attempt++) {
    const res = await opts.provider.generate({ model: opts.model, system: [{ text: system }], messages, tools: [], maxTokens: opts.maxTokens ?? 16_000 });
    const text = textOf(res.content);
    messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
    let parsed: { rationale?: string; spec?: HarnessSpec };
    try {
      parsed = extractJson(text) as typeof parsed;
    } catch {
      problems = ['response was not valid JSON'];
      messages.push({ role: 'user', content: [{ type: 'text', text: 'Your response was not valid JSON. Respond with ONLY {"rationale": ..., "spec": {...}}.' }] });
      continue;
    }
    const spec = parsed.spec;
    if (!spec) {
      problems = ['missing "spec"'];
      messages.push({ role: 'user', content: [{ type: 'text', text: 'Missing "spec". Respond with {"rationale": ..., "spec": {...}}.' }] });
      continue;
    }
    rationale = parsed.rationale ?? '';
    problems = checkDesignedSpec(spec);
    if (!problems.length) return { spec, rationale, recommendation, attempts: attempt, problems: [] };
    base = spec;
    messages.push({ role: 'user', content: [{ type: 'text', text: `The spec has problems:\n${problems.map((p) => `- ${p}`).join('\n')}\nFix them and respond with the full corrected JSON.` }] });
  }
  // Fall back to the heuristic spec rather than returning something invalid.
  const fallback = getBlueprint(recommendation.blueprint).build({ ...recommendation.params, ...opts.params });
  return { spec: fallback, rationale: `LLM design failed validation (${problems.join('; ')}); using heuristic blueprint ${recommendation.blueprint}.`, recommendation, attempts: maxRepairs + 1, problems };
}
