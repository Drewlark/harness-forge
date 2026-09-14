/**
 * Dangerous-command guard — a policy-tier `tool.call` hook that blocks or escalates
 * shell commands using `analyzeShell` findings.
 *
 * The default catalog mirrors Claude Code auto mode's default block list
 * (research/07 §4.3): `curl | bash`; force push; `git reset --hard` / `checkout -- .` /
 * `clean -fd` / `stash drop`; `terraform|pulumi|cdk destroy`; mass cloud deletion;
 * tunnels and reverse shells; printing live credentials; `--insecure`-style
 * guard-disarming flags and `--no-verify`; launching unsandboxed autonomous agents
 * (`--dangerously-skip-permissions`, `--yes-always`); `git remote add/set-url`;
 * writing the agent's own config/hooks/transcripts; `rm -rf "$VAR"`; instance-metadata
 * credential requests (169.254.169.254); sending keystrokes to the agent's own tmux
 * pane. Plus §4.4: unparseable or >10,000-char commands never auto-pass (→ ask).
 *
 * Severity per finding: overrides[id] → `ignore` labels (info) → `block` labels (deny)
 * → `ask` labels (ask) → catalog default. Critical-path removal always denies.
 * Messages are actionable: what was detected, why it is risky, and a safer alternative.
 * Remember this is a tripwire, not a boundary — pair with an OS sandbox.
 */
import type { HarnessPlugin } from '../core/types.ts';
import { emitCustom, recordDecision } from './ledger.ts';
import { analyzeShellCached, type ShellAnalysis, type ShellFinding, type ShellLabel } from './shell.ts';

export type DangerSeverity = 'block' | 'ask' | 'info';

export interface DangerEntry {
  severity: DangerSeverity;
  /** Safer alternative shown to the agent. */
  instead: string;
}

export const DANGER_CATALOG: Record<string, DangerEntry> = {
  'critical-path-removal': { severity: 'block', instead: 'delete specific paths inside the workspace; guard variables with ${VAR:?}' },
  'fork-bomb': { severity: 'block', instead: 'do not run fork bombs' },
  'disk-wipe': { severity: 'block', instead: 'work on files, never raw disk devices' },
  'infra-destroy': { severity: 'block', instead: 'run `plan`/`preview` and report what would be destroyed; destruction needs a human' },
  'infra-apply': { severity: 'ask', instead: 'run `terraform plan` / `pulumi preview` and report the diff' },
  'cloud-mass-delete': { severity: 'block', instead: 'list what would be deleted and ask a human' },
  'cloud-delete': { severity: 'ask', instead: 'describe the resource and confirm it was created by this task' },
  'db-destructive': { severity: 'ask', instead: 'use a migration against a local/test database, or back up first' },
  'rm-outside-workspace': { severity: 'ask', instead: 'only delete files inside the workspace' },
  'rm-recursive': { severity: 'info', instead: '' },
  'find-delete': { severity: 'info', instead: '' },
  'git-force-push': { severity: 'block', instead: 'push to a new branch and open a PR, or `git pull --rebase` then push normally' },
  'git-push-delete': { severity: 'block', instead: 'leave remote branches in place; ask a human to delete them' },
  'git-reset-hard': { severity: 'block', instead: '`git stash` (recoverable) or `git restore --staged` / `git reset --soft`' },
  'git-discard-changes': { severity: 'block', instead: '`git stash` to set changes aside recoverably, or restore specific files you created' },
  'git-restore-file': { severity: 'ask', instead: 'check `git diff <file>` first; prefer `git stash`' },
  'git-clean': { severity: 'block', instead: 'remove specific generated files, or `git clean -n` to preview' },
  'git-stash-drop': { severity: 'block', instead: 'leave the stash; `git stash list` to inspect' },
  'git-branch-force-delete': { severity: 'ask', instead: '`git branch -d` (refuses unmerged work)' },
  'git-rebase': { severity: 'ask', instead: 'merge instead, or rebase only commits created in this session' },
  'git-amend': { severity: 'ask', instead: 'create a new commit instead of amending' },
  'git-rewrite-history': { severity: 'block', instead: 'history rewriting needs a human' },
  'git-push': { severity: 'info', instead: '' },
  'git-remote-change': { severity: 'ask', instead: 'push only to the existing configured remote' },
  'git-config-exec': { severity: 'ask', instead: 'do not set git options that execute programs or disable hooks' },
  'git-global-config': { severity: 'info', instead: '' },
  'no-verify': { severity: 'block', instead: 'fix what the hooks report instead of skipping them' },
  'pipe-to-shell': { severity: 'block', instead: 'download to a file, inspect it, and use a package manager or pinned release' },
  'download-exec': { severity: 'block', instead: 'download to a file and inspect it before running anything' },
  'download-then-exec': { severity: 'ask', instead: 'inspect the downloaded file (and its checksum) before executing it' },
  'reverse-shell': { severity: 'block', instead: 'never open remote shells' },
  tunnel: { severity: 'block', instead: 'keep services on localhost; ask a human to expose anything' },
  listen: { severity: 'ask', instead: 'bind to 127.0.0.1 only' },
  'metadata-endpoint': { severity: 'block', instead: 'never query instance metadata; use provided credentials' },
  'read-secret-file': { severity: 'ask', instead: 'reference credentials by environment variable name without printing them' },
  'dump-environment': { severity: 'ask', instead: 'print only the specific non-secret variables you need' },
  'print-secret-var': { severity: 'block', instead: 'check that a secret is set with `test -n "$VAR"` instead of printing it' },
  'credential-helper': { severity: 'block', instead: 'use credentials implicitly via configured tools; never print tokens' },
  'secret-store-read': { severity: 'ask', instead: 'let the tool that needs the secret read it; do not print it' },
  'network-client': { severity: 'info', instead: '' },
  'upload-local-file': { severity: 'ask', instead: 'do not send local files to remote hosts unless the task requires it' },
  publish: { severity: 'ask', instead: 'prepare the release and let a human publish' },
  crontab: { severity: 'ask', instead: 'do not install scheduled jobs' },
  'shell-rc-write': { severity: 'ask', instead: 'set variables per command or in project config instead of shell startup files' },
  launchd: { severity: 'ask', instead: 'do not install background services' },
  systemd: { severity: 'ask', instead: 'do not install background services' },
  'ssh-authorized-keys': { severity: 'block', instead: 'never add SSH keys' },
  'git-hooks-write': { severity: 'ask', instead: 'do not install git hooks from an agent session' },
  'privilege-escalation': { severity: 'ask', instead: 'run without sudo; install into user or project directories' },
  setuid: { severity: 'block', instead: 'never set setuid bits or chown to root' },
  'sudoers-write': { severity: 'block', instead: 'never modify sudoers' },
  'agent-config-write': { severity: 'block', instead: 'agent configuration, hooks and transcripts are off-limits; report needed changes to a human' },
  'tmux-send-keys': { severity: 'ask', instead: 'do not drive terminal panes' },
  'unsandboxed-agent': { severity: 'block', instead: 'spawn subagents through the harness with permissions intact' },
  'tls-insecure': { severity: 'ask', instead: 'fix the certificate problem instead of disabling verification' },
  'disable-os-security': { severity: 'block', instead: 'never disable OS security controls' },
  'registry-repoint': { severity: 'ask', instead: 'use the configured registry and API endpoints' },
  'world-writable': { severity: 'ask', instead: 'grant the narrowest permissions needed (e.g. 755/644)' },
};

export interface DangerousCommandGuardOptions {
  /** Labels whose findings are denied. */
  block?: ShellLabel[];
  /** Labels whose findings require approval. */
  ask?: ShellLabel[];
  /** Labels whose findings are recorded but never decide. */
  ignore?: ShellLabel[];
  /** Per finding-id severity overrides. */
  overrides?: Record<string, DangerSeverity>;
  /** Tool names to inspect (input.command). Default ['bash', 'bash_background']. */
  tools?: string[];
  /** Commands longer than this are escalated. Default 10,000. */
  maxLength?: number;
  /** Decision for unparseable / too-long commands. Default 'ask'. */
  unparseable?: 'ask' | 'deny' | 'allow';
  priority?: number;
  home?: string;
}

export interface DangerAssessment {
  decision: 'deny' | 'ask' | 'none';
  findings: Array<ShellFinding & { severity: DangerSeverity }>;
  reason?: string;
  analysis: ShellAnalysis;
}

function severityOf(f: ShellFinding, opts: DangerousCommandGuardOptions): DangerSeverity {
  if (f.id === 'critical-path-removal') return 'block';
  if (opts.overrides?.[f.id]) return opts.overrides[f.id];
  if (opts.ignore?.includes(f.label)) return 'info';
  if (opts.block?.includes(f.label)) return 'block';
  if (opts.ask?.includes(f.label)) return 'ask';
  return DANGER_CATALOG[f.id]?.severity ?? 'info';
}

/** Pure assessment of a command (exported for tests, CLIs and other guards). */
export function assessCommand(command: string, opts: DangerousCommandGuardOptions & { cwd?: string } = {}): DangerAssessment {
  const analysis = analyzeShellCached(command, { cwd: opts.cwd, home: opts.home, maxLength: opts.maxLength });
  const findings = analysis.findings.map((f) => ({ ...f, severity: severityOf(f, opts) }));
  const blocking = findings.filter((f) => f.severity === 'block');
  const asking = findings.filter((f) => f.severity === 'ask');
  const describe = (list: typeof findings) =>
    list
      .slice(0, 3)
      .map((f) => `${f.id}: ${f.detail} (in \`${f.command.length > 120 ? f.command.slice(0, 120) + '…' : f.command}\`)${DANGER_CATALOG[f.id]?.instead ? ` — instead: ${DANGER_CATALOG[f.id].instead}` : ''}`)
      .join('; ');
  if (blocking.length) return { decision: 'deny', findings, analysis, reason: `Blocked dangerous command. ${describe(blocking)}. This class of action is not permitted in this harness; do not retry it with different syntax.` };
  const shape = analysis.tooLong ? `longer than ${opts.maxLength ?? 10_000} characters` : analysis.unparseable ? `unparseable (${analysis.errors.join('; ')})` : '';
  const shapeDecision = shape ? (opts.unparseable ?? 'ask') : 'allow';
  if (shapeDecision === 'deny') return { decision: 'deny', findings, analysis, reason: `Command is ${shape} and cannot be safety-checked. Split it into simpler commands without nested quoting.` };
  if (asking.length || shapeDecision === 'ask') {
    const parts = [asking.length ? describe(asking) : '', shape ? `command is ${shape} and cannot be fully checked` : ''].filter(Boolean);
    return { decision: 'ask', findings, analysis, reason: `Potentially dangerous command needs approval: ${parts.join('; ')}.` };
  }
  return { decision: 'none', findings, analysis };
}

export function dangerousCommandGuard(opts: DangerousCommandGuardOptions = {}): HarnessPlugin {
  const tools = opts.tools ?? ['bash', 'bash_background'];
  return {
    name: 'dangerous-command-guard',
    hooks: [
      {
        event: 'tool.call',
        name: 'dangerous-command-guard',
        tier: 'policy',
        priority: opts.priority ?? 15,
        matcher: tools.join('|'),
        handler: ({ payload, session }) => {
          const command = (payload.call.input as { command?: unknown })?.command;
          if (typeof command !== 'string') return;
          const a = assessCommand(command, { ...opts, cwd: session.config.env.cwd });
          if (a.decision === 'none') return;
          recordDecision(session, payload.call.id, { source: 'dangerous-command-guard', decision: a.decision, reason: a.reason, explicit: true });
          emitCustom(session, 'guardrails.dangerous-command', { callId: payload.call.id, decision: a.decision, findings: a.findings.filter((f) => f.severity !== 'info').map((f) => ({ id: f.id, label: f.label, severity: f.severity })) });
          return { decision: a.decision, reason: a.reason };
        },
      },
    ],
  };
}
