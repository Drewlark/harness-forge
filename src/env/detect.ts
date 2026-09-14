/**
 * Environment detection — `preflight()` reports which isolation backends work on
 * this machine; `bestLocalEnvironment()` picks the strongest local one.
 *
 * Why: capability negotiation beats lowest-common-denominator design, and backends
 * must be *probed*, not assumed: sandbox-exec is deprecated-but-present on macOS,
 * bwrap may be installed yet blocked by Ubuntu 24.04+ AppArmor user-namespace rules,
 * and the docker CLI may exist without a daemon (research/03 §1.3, §7.2
 * `preflight()`, §7.11 defaults matrix: Seatbelt on macOS, bwrap on Linux).
 *
 * Semantics: `bestLocalEnvironment` returns Seatbelt on macOS, bwrap on Linux (when its
 * smoke test passes), else an unsandboxed LocalEnvironment plus a loud warning — or
 * throws when `requireSandbox` is set. It never silently weakens a policy: backends
 * that can't enforce the requested network policy throw.
 */
import fs from 'node:fs';
import type { Environment } from '../core/types.ts';
import { BwrapEnvironment } from './bwrap.ts';
import { LocalEnvironment, spawnCapture } from './local.ts';
import { describeNetworkPolicy, type SandboxPolicy } from './policy.ts';
import { SANDBOX_EXEC_PATH, SeatbeltEnvironment } from './seatbelt.ts';

export interface BackendStatus {
  available: boolean;
  detail: string;
}

export interface PreflightReport {
  platform: NodeJS.Platform;
  arch: string;
  seatbelt: BackendStatus;
  bwrap: BackendStatus & { userNamespaces?: boolean };
  docker: BackendStatus & { cli?: boolean; daemon?: boolean };
  git: BackendStatus & { version?: string };
  /** Copy-on-write snapshot mechanism expected for local snapshots. */
  snapshots: 'apfs-clone' | 'reflink-or-copy' | 'copy';
  recommended: 'seatbelt' | 'bwrap' | 'local';
  warnings: string[];
}

async function run(file: string, args: string[], timeoutMs: number) {
  return spawnCapture(file, args, { cwd: process.cwd(), env: process.env, timeoutMs, maxOutputBytes: 64_000 });
}

export async function preflight(opts: { docker?: boolean; timeoutMs?: number } = {}): Promise<PreflightReport> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const warnings: string[] = [];
  const platform = process.platform;

  let seatbelt: BackendStatus = { available: false, detail: 'not macOS' };
  if (platform === 'darwin') {
    if (!fs.existsSync(SANDBOX_EXEC_PATH)) seatbelt = { available: false, detail: `${SANDBOX_EXEC_PATH} not found` };
    else {
      const r = await run(SANDBOX_EXEC_PATH, ['-p', '(version 1)(allow default)', '/usr/bin/true'], timeoutMs);
      seatbelt = r.exitCode === 0 ? { available: true, detail: 'sandbox-exec smoke test passed' } : { available: false, detail: `sandbox-exec smoke test failed: ${r.stderr.trim()}` };
    }
  }

  let bwrap: PreflightReport['bwrap'] = { available: false, detail: 'not Linux' };
  if (platform === 'linux') {
    if (!BwrapEnvironment.isAvailable()) bwrap = { available: false, detail: 'bwrap not found on PATH (install bubblewrap)' };
    else {
      const r = await run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--die-with-parent', 'true'], timeoutMs);
      bwrap =
        r.exitCode === 0
          ? { available: true, userNamespaces: true, detail: 'bwrap smoke test passed' }
          : {
              available: false,
              userNamespaces: false,
              detail: `bwrap smoke test failed (${r.stderr.trim()}); unprivileged user namespaces may be blocked (Ubuntu 24.04+ AppArmor: allow bwrap or set kernel.apparmor_restrict_unprivileged_userns=0)`,
            };
    }
  }

  let docker: PreflightReport['docker'] = { available: false, detail: 'not checked' };
  if (opts.docker ?? true) {
    const r = await run('docker', ['version', '--format', '{{.Server.Version}}'], timeoutMs);
    if (r.exitCode === -2 || /ENOENT/.test(r.stderr)) docker = { available: false, cli: false, detail: 'docker CLI not found' };
    else if (r.exitCode !== 0) docker = { available: false, cli: true, daemon: false, detail: `docker daemon not reachable: ${r.stderr.trim().split('\n')[0]}` };
    else docker = { available: true, cli: true, daemon: true, detail: `docker server ${r.stdout.trim()}` };
  }

  const g = await run('git', ['--version'], timeoutMs);
  const gitStatus: PreflightReport['git'] = g.exitCode === 0 ? { available: true, version: g.stdout.trim().replace(/^git version /, ''), detail: g.stdout.trim() } : { available: false, detail: 'git not found' };

  const recommended = seatbelt.available ? 'seatbelt' : bwrap.available ? 'bwrap' : 'local';
  if (recommended === 'local') warnings.push(`no OS sandbox available on ${platform} (${platform === 'darwin' ? seatbelt.detail : platform === 'linux' ? bwrap.detail : 'unsupported platform'}); commands would run unsandboxed`);

  return {
    platform,
    arch: process.arch,
    seatbelt,
    bwrap,
    docker,
    git: gitStatus,
    snapshots: platform === 'darwin' ? 'apfs-clone' : platform === 'linux' ? 'reflink-or-copy' : 'copy',
    recommended,
    warnings,
  };
}

export interface BestLocalEnvironmentOptions {
  cwd: string;
  policy?: SandboxPolicy;
  /** Throw instead of falling back to an unsandboxed LocalEnvironment. Default false. */
  requireSandbox?: boolean;
  /** Called with each warning (default: console.warn). */
  onWarning?: (message: string) => void;
  /** Reuse an existing preflight report. */
  preflight?: PreflightReport;
}

export interface BestLocalEnvironment {
  env: Environment;
  kind: 'seatbelt' | 'bwrap' | 'local';
  warnings: string[];
  preflight: PreflightReport;
}

export async function bestLocalEnvironment(opts: BestLocalEnvironmentOptions): Promise<BestLocalEnvironment> {
  const report = opts.preflight ?? (await preflight({ docker: false }));
  const warn = opts.onWarning ?? ((m: string) => console.warn(`[harness-forge] ${m}`));
  const warnings: string[] = [];
  const policy = { filesystem: opts.policy?.filesystem, network: opts.policy?.network };
  if (report.recommended === 'seatbelt') {
    return { env: new SeatbeltEnvironment({ cwd: opts.cwd, ...policy }), kind: 'seatbelt', warnings, preflight: report };
  }
  if (report.recommended === 'bwrap') {
    return { env: new BwrapEnvironment({ cwd: opts.cwd, ...policy }), kind: 'bwrap', warnings, preflight: report };
  }
  const reason = report.warnings[0] ?? 'no OS sandbox available';
  if (opts.requireSandbox) throw new Error(`bestLocalEnvironment: sandbox required but ${reason}`);
  const net = opts.policy?.network ?? { mode: 'none' };
  const msg = `${reason}. Falling back to an UNSANDBOXED local environment: only in-process file operations are confined to ${opts.cwd}; the filesystem policy and "${describeNetworkPolicy(net)}" are NOT enforced for commands.`;
  warnings.push(msg);
  warn(msg);
  const env = new LocalEnvironment({ cwd: opts.cwd, confineToRoot: true, description: `local host process (NO sandbox: ${reason}), workspace ${opts.cwd}; network and filesystem are not restricted for commands` });
  return { env, kind: 'local', warnings, preflight: report };
}
