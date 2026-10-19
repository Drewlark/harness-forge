/**
 * HarnessSpec → OverlaySpec — deliver a composed harness through Claude Code / Codex instead of the
 * in-process Session.
 *
 * The same component names the registry resolves (src/compose/registry.ts) map onto overlay
 * features: autonomy/stop-gate → stop-gate.mjs, autonomy/goal → goal-continue.mjs,
 * autonomy/auto-continue → auto-continue.mjs, autonomy/stuck-detector → loop-detect.mjs,
 * autonomy/protected-paths → protect-paths.mjs, autonomy/operator-controls → kill-switch.mjs +
 * steer.mjs, autonomy/budget + limits → budget.mjs (tool calls / wall clock; dollars go to
 * `--max-budget-usd` in ralph.sh), autonomy/git-checkpoints(on stop) → commit-on-stop.mjs,
 * autonomy/notify → notify.mjs, outerLoop → harness/ralph.sh.
 *
 * Only command-shaped verifiers survive (file checks are compiled to `test`/`grep` commands): hooks
 * can run shell commands, not in-process LLM judges. Permission rules are passed through only when
 * they already use the Claude Code `Tool(specifier)` syntax (research/07 §4.1).
 * The CLI (`hforge overlay <claude-code|codex> spec.json`) picks this up via the generator modules.
 */
import type { HarnessSpec, VerifierSpec } from '../compose/spec.ts';
import { snippet } from '../prompts/library.ts';
import type { NotifyChannelSpec, OverlayAutonomy, OverlaySpec, OverlayVerifier, PermissionMode } from './spec.ts';
import { sq } from './spec.ts';

function verifierToCommand(v: VerifierSpec): OverlayVerifier | null {
  if ('command' in v) return { name: v.name, command: v.command, ...(v.timeoutMs ? { timeoutSec: Math.ceil(v.timeoutMs / 1000) } : {}), ...(v.hint ? { hint: v.hint } : {}) };
  if ('files' in v) {
    const parts = [
      ...(v.files.mustExist ?? []).map((p) => `test -e ${sq(p)}`),
      ...(v.files.mustNotExist ?? []).map((p) => `! test -e ${sq(p)}`),
      ...(v.files.contains ?? []).map((c) => `grep -Eq -e ${sq(c.pattern)} -- ${sq(c.path)}`),
    ];
    return parts.length ? { name: v.name, command: parts.join(' && ') } : null;
  }
  return null;
}

const CLAUDE_RULE = /^(?:[A-Z][A-Za-z0-9_]*(?:\(.*\))?|mcp__[A-Za-z0-9_*-]+(?:__[A-Za-z0-9_*-]+)?)$/;

export function overlaySpecFromHarnessSpec(spec: HarnessSpec): OverlaySpec {
  const verifiers = (spec.verifiers ?? []).map(verifierToCommand).filter((v): v is OverlayVerifier => !!v);
  const known = new Set(verifiers.map((v) => v.name));
  const names = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && known.has(n)) : undefined);
  const autonomy: OverlayAutonomy = { stopGate: false, killSwitch: false, steer: false };
  let protectedPaths: OverlaySpec['protectedPaths'] = [];
  let notify: OverlaySpec['notify'];

  for (const c of spec.components ?? []) {
    if (c.enabled === false) continue;
    const o = (c.with ?? {}) as Record<string, any>;
    switch (c.use) {
      case 'autonomy/goal':
        autonomy.goal = { objective: o.objective ?? spec.description, maxContinuations: o.maxContinuations, allowImpossible: o.allowImpossible, blockedRepeats: o.blockedRepeats, verifiers: names(o.verifiers) };
        break;
      case 'autonomy/stop-gate':
        autonomy.stopGate = true;
        if (Array.isArray(o.verifiers)) autonomy.stopGateVerifiers = names(o.verifiers);
        if (typeof o.maxBlocks === 'number') autonomy.maxStopBlocks = o.maxBlocks;
        break;
      case 'autonomy/auto-continue':
        autonomy.autoContinue = { maxNudges: o.maxNudges, decisionsFile: o.decisionsFile, requireEvidence: o.requireEvidence };
        break;
      case 'autonomy/stuck-detector':
        autonomy.loopDetect = { repeatWarn: o.repeatThreshold ?? 3, repeatBlock: Math.max((o.repeatThreshold ?? 3) + 2, 5) };
        break;
      case 'autonomy/protected-paths':
        protectedPaths = { patterns: o.patterns ?? ['tests/**', '**/*.test.*', '**/test_*.py'], reason: o.reason };
        break;
      case 'autonomy/operator-controls':
        autonomy.killSwitch = { file: o.killFile };
        autonomy.steer = { file: o.steerFile };
        break;
      case 'autonomy/git-checkpoints':
        if (!o.on || (Array.isArray(o.on) && o.on.includes('stop'))) autonomy.commitOnStop = true;
        break;
      case 'autonomy/budget':
        if (o.maxToolCalls || o.maxWallClockMs) autonomy.budget = { maxToolCalls: o.maxToolCalls, ...(o.maxWallClockMs ? { maxWallClockMin: Math.ceil(o.maxWallClockMs / 60000) } : {}) };
        break;
      case 'autonomy/notify': {
        const channels = ((o.channels ?? []) as any[])
          .map((ch): NotifyChannelSpec | null => (ch === 'macos' ? { type: 'macos' } : ch?.webhook ? { type: 'webhook', url: ch.webhook } : ch?.ntfy ? { type: 'ntfy', url: ch.ntfy } : ch?.file ? { type: 'file', path: ch.file } : null))
          .filter((x): x is NotifyChannelSpec => !!x);
        if (channels.length) notify = { channels, minLevel: o.minLevel, title: o.title };
        break;
      }
    }
  }
  if (spec.limits?.maxToolCalls || spec.limits?.maxWallClockMinutes) autonomy.budget = { ...(autonomy.budget || {}), ...(spec.limits.maxToolCalls ? { maxToolCalls: spec.limits.maxToolCalls } : {}), ...(spec.limits.maxWallClockMinutes ? { maxWallClockMin: spec.limits.maxWallClockMinutes } : {}) };

  const modeMap: Record<string, PermissionMode> = { autonomous: 'acceptEdits', interactive: 'default', plan: 'plan', bypass: 'bypassPermissions' };
  const rules = spec.permissions?.rules ?? {};
  const pass = (l?: string[]) => (l ?? []).filter((r) => CLAUDE_RULE.test(r));
  const instructions = [spec.system, ...(spec.prompts ?? []).map((id) => { try { return snippet(id); } catch { return ''; } })].filter(Boolean).join('\n\n');
  const ol = spec.outerLoop;
  const planFile = ol ? ('markdown' in ol.tasks ? ol.tasks.markdown : ol.promptFiles?.plan) : undefined;
  const sandboxed = ['seatbelt', 'bwrap', 'docker', 'worktree'].includes(spec.environment?.kind);

  return {
    name: spec.name,
    objective: spec.description,
    ...(instructions ? { instructions } : {}),
    verifiers,
    protectedPaths,
    autonomy,
    permissions: { ...(spec.permissions ? { defaultMode: modeMap[spec.permissions.mode] } : {}), allow: pass(rules.allow), ask: pass(rules.ask), deny: [...pass(rules.deny), ...pass(rules.forbid)] },
    ...(notify ? { notify } : {}),
    ...(ol
      ? {
          ralph: {
            planFile,
            maxIterations: ol.maxEpisodes,
            maxConsecutiveFailures: ol.maxConsecutiveFailures,
            commit: ol.git?.commit ?? true,
            maxTotalUsd: spec.limits?.maxCostUsd,
            ...(spec.limits?.maxWallClockMinutes ? { maxHours: spec.limits.maxWallClockMinutes / 60, iterationTimeoutMin: Math.min(45, Math.ceil(spec.limits.maxWallClockMinutes)) } : {}),
            // --permission-mode on the command line overrides settings.json defaultMode.
            ...(spec.permissions ? { permissionMode: modeMap[spec.permissions.mode] } : {}),
            ...(ol.killFile ? { killFile: ol.killFile } : {}),
            model: spec.model?.provider === 'anthropic' ? spec.model.model : undefined,
          },
        }
      : {}),
    codex: {
      ...(spec.model?.provider === 'openai-compatible' ? { model: spec.model.model } : {}),
      ...(sandboxed ? { sandboxMode: 'workspace-write' as const } : {}),
      ...(spec.environment?.network === 'none' ? { networkAccess: false } : spec.environment?.network === 'all' ? { networkAccess: true } : {}),
      ...(spec.environment?.writable?.length ? { writableRoots: spec.environment.writable } : {}),
      ...(spec.permissions?.mode === 'autonomous' || spec.permissions?.mode === 'bypass' ? { approvalPolicy: 'never' as const } : {}),
    },
  };
}
