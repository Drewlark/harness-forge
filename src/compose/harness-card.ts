/**
 * Harness cards — what a measured harness actually ran, for every eval report.
 *
 * Why: the scaffold around a model moves benchmark scores as much as the model does, so a
 * score without its harness is not reproducible or comparable. Same-model harness swaps
 * move Terminal-Bench by 10–17 points (research/08 §5.1), and published comparisons have
 * found harness variance large enough to reverse model rankings. A card records the
 * choices that plausibly matter (model and reasoning settings, served window, profile,
 * tools, components, context strategy, verifiers, prompts, limits, sandbox) plus a hash
 * of the whole spec, so two runs can be checked for "same harness" without diffing JSON.
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../core/util.ts';
import { profileFor } from './profiles.ts';
import type { HarnessSpec } from './spec.ts';

export interface HarnessCard {
  name: string;
  blueprint?: string;
  model: string;
  provider: string;
  effort?: string;
  contextWindow?: number;
  profile: string;
  tools: string;
  components: string[];
  contextStrategy: string;
  verifiers: string[];
  prompts: string[];
  limits: string;
  environment: string;
  permissions: string;
  /** sha256 of the canonical spec (first 12 hex chars). Equal hashes = same harness. */
  specHash: string;
}

export function harnessCard(spec: HarnessSpec): HarnessCard {
  const l = spec.limits ?? {};
  const net = spec.environment.network;
  return {
    name: spec.name,
    blueprint: spec.blueprint,
    model: spec.model.model,
    provider: spec.model.provider,
    effort: spec.model.effort,
    // model.contextWindow arrives with the openai-compatible window option; read it loosely so cards work either way.
    contextWindow: (spec.model as { contextWindow?: number }).contextWindow,
    profile: profileFor(spec.model.model, spec.model.profile).id,
    tools: (spec as { tools?: { preset?: string } }).tools?.preset ?? 'default',
    components: spec.components.map((c) => (c.with && Object.keys(c.with).length ? `${c.use}(${Object.keys(c.with).sort().join(',')})` : c.use)),
    contextStrategy: spec.context?.strategy ?? 'none',
    verifiers: (spec.verifiers ?? []).map((v) => ('command' in v ? `${v.name}: ${v.command}` : v.name)),
    prompts: spec.prompts ?? [],
    limits: [l.maxTurns && `${l.maxTurns} turns`, l.maxWallClockMinutes && `${l.maxWallClockMinutes} min`, l.maxCostUsd !== undefined && `$${l.maxCostUsd}`, l.maxToolCalls && `${l.maxToolCalls} tool calls`, l.maxTokens && `${l.maxTokens} tokens`].filter(Boolean).join(', ') || 'none',
    environment: `${spec.environment.kind}${net === undefined ? '' : `, network ${typeof net === 'string' ? net : `allow ${net.allow.join(',')}`}`}`,
    permissions: spec.permissions ? `${spec.permissions.mode}${spec.permissions.approver ? `, approver ${spec.permissions.approver}` : ''}` : 'default',
    specHash: createHash('sha256').update(stableStringify(spec)).digest('hex').slice(0, 12),
  };
}

const FIELDS: Array<[keyof HarnessCard, string]> = [
  ['model', 'Model'],
  ['provider', 'Provider'],
  ['effort', 'Effort'],
  ['contextWindow', 'Context window'],
  ['profile', 'Profile'],
  ['blueprint', 'Blueprint'],
  ['tools', 'Tools'],
  ['components', 'Components'],
  ['contextStrategy', 'Context strategy'],
  ['verifiers', 'Verifiers'],
  ['prompts', 'Prompt sections'],
  ['limits', 'Limits'],
  ['environment', 'Environment'],
  ['permissions', 'Permissions'],
  ['specHash', 'Spec hash'],
];

const show = (v: unknown) => (Array.isArray(v) ? (v.length ? v.join('<br>') : '—') : v === undefined || v === '' ? '—' : String(v).replace(/\|/g, '\\|'));

/** Markdown table with one column per variant; rows that differ between variants are bold. */
export function renderHarnessCards(cards: Record<string, HarnessCard>): string {
  const names = Object.keys(cards);
  const rows = FIELDS.map(([key, label]) => {
    const values = names.map((n) => show(cards[n][key]));
    const differs = names.length > 1 && new Set(values).size > 1;
    return `| ${differs ? `**${label}**` : label} | ${values.join(' | ')} |`;
  });
  return [
    '## Harness cards',
    '',
    names.length > 1 ? 'Rows in bold differ between variants.' : '',
    '',
    `| Field | ${names.map((n) => `\`${n}\``).join(' | ')} |`,
    `| --- | ${names.map(() => '---').join(' | ')} |`,
    ...rows,
    '',
  ].join('\n');
}
