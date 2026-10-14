/**
 * BwrapEnvironment — Linux bubblewrap sandbox for local commands.
 *
 * Why: bubblewrap uses unprivileged user namespaces, needs no daemon, and is what
 * Codex now defaults to on Linux (Landlock is its legacy fallback) and what srt uses
 * (research/03 §1.3, §7.11 "Linux dev / CI default").
 *
 * Mount plan (later mounts shadow earlier ones; Codex linux-sandbox layering):
 *  1. `--die-with-parent --new-session` (no orphans, no TIOCSTI into the parent tty),
 *     `--unshare-pid --unshare-ipc`, and `--unshare-net` when network is `none`.
 *  2. read.default allow → `--ro-bind / /`; deny → only system dirs + read.allow.
 *  3. `--dev /dev --proc /proc --tmpfs /tmp` (private /tmp per command).
 *  4. read denies masked (dir → `--tmpfs` + `--remount-ro`, file → `/dev/null` bind),
 *     read allows re-opened, least specific first.
 *  5. writable roots (+ the session tmp dir) `--bind`.
 *  6. write-deny + protected paths re-bound read-only (`--ro-bind`).
 *  7. read denies inside a writable root masked again (step 5 shadowed them), with
 *     whatever steps 4-6 mounted inside them re-mounted on top, least specific first.
 *
 * Limitations (documented, as in srt on Linux): protected/deny paths are only
 * enforced if they already exist (a bind needs a source); `allowlist` networking
 * cannot confine egress to a host proxy without a network-namespace bridge (srt uses
 * socat + bind-mounted unix sockets), so it is refused unless
 * `allowUnenforcedNetworkAllowlist` acknowledges advisory-only enforcement
 * (research/03 §7.3: fail closed or record an explicit downgrade). Ubuntu 24.04+
 * AppArmor may block unprivileged user namespaces (see detect.ts preflight).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { NetworkPolicy, ResolvedFilesystemPolicy } from './policy.ts';
import { canonicalPath } from './policy.ts';
import { SandboxedEnvironment, type SandboxedEnvironmentOptions } from './sandboxed.ts';

export type PathProbe = (p: string) => 'dir' | 'file' | null;

export const LINUX_SYSTEM_READ_PATHS: readonly string[] = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/etc', '/opt', '/nix/store', '/run/current-system'];

export interface BwrapEnvironmentOptions extends SandboxedEnvironmentOptions {
  bwrapPath?: string;
  /** Default true. */
  unsharePid?: boolean;
  /** Default true. */
  unshareIpc?: boolean;
  /** Accept that allowlist mode only sets proxy env vars and cannot block direct egress. Default false (throws). */
  allowUnenforcedNetworkAllowlist?: boolean;
  readSystemPaths?: string[];
  extraArgs?: string[];
  /** Filesystem probe used when generating argv (tests). */
  probe?: PathProbe;
}

export interface BwrapArgsInput {
  command: string;
  cwd: string;
  shell?: string;
  fs: ResolvedFilesystemPolicy;
  network: NetworkPolicy;
  unsharePid?: boolean;
  unshareIpc?: boolean;
  readSystemPaths?: string[];
  extraArgs?: string[];
  probe?: PathProbe;
}

export const defaultProbe: PathProbe = (p) => {
  const s = fs.statSync(p, { throwIfNoEntry: false });
  return s ? (s.isDirectory() ? 'dir' : 'file') : null;
};

/** Generate the bwrap argv (without the bwrap binary itself). Pure given `probe`; exported for tests. */
export function buildBwrapArgs(i: BwrapArgsInput): string[] {
  const probe = i.probe ?? defaultProbe;
  const r = i.fs;
  const a: string[] = ['--die-with-parent', '--new-session'];
  if (i.unsharePid ?? true) a.push('--unshare-pid');
  if (i.unshareIpc ?? true) a.push('--unshare-ipc');
  if (i.network.mode === 'none') a.push('--unshare-net');

  if (r.readDefault === 'allow') a.push('--ro-bind', '/', '/');
  else for (const p of i.readSystemPaths ?? LINUX_SYSTEM_READ_PATHS) a.push('--ro-bind-try', p, p);
  a.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp');

  type Rule = { p: string; allow: boolean };
  const readRules: Rule[] = [...r.readDeny.map((p) => ({ p, allow: false })), ...r.readAllow.map((p) => ({ p, allow: true }))];
  readRules.sort((x, y) => x.p.length - y.p.length || Number(y.allow) - Number(x.allow));
  for (const rule of readRules) {
    const kind = probe(rule.p);
    if (!kind) continue;
    if (rule.allow) a.push('--ro-bind', rule.p, rule.p);
    else if (kind === 'dir') a.push('--tmpfs', rule.p, '--remount-ro', rule.p);
    else a.push('--ro-bind', '/dev/null', rule.p);
  }

  const byLength = (x: string, y: string) => x.length - y.length;
  for (const root of [...r.writeAllow].sort(byLength)) {
    if (probe(root)) a.push('--bind', root, root);
  }
  for (const p of [...new Set([...r.writeDeny, ...r.protected])].sort(byLength)) {
    if (probe(p) && r.writeAllow.some((w) => p === w || p.startsWith(w + path.sep))) a.push('--ro-bind', p, p);
  }

  // 7. A read-deny mask inside a writable root was shadowed by that root's `--bind` (step 5),
  // leaving e.g. denyRead ['.env'] readable to commands. Re-apply those masks, then re-mount
  // what steps 4-6 had placed strictly inside them, least specific first, so the most
  // specific rule still wins. Policies without such a deny produce the same argv as before.
  const under = (p: string, root: string) => p === root || p.startsWith(root + path.sep);
  const inWritable = (p: string) => r.writeAllow.some((w) => under(p, w));
  const readOnly = [...new Set([...r.writeDeny, ...r.protected])];
  const remask = r.readDeny.filter((d) => inWritable(d) && probe(d));
  if (remask.length) {
    const inside = (p: string) => remask.some((d) => p !== d && under(p, d));
    type Op = { p: string; deny: boolean; args: string[] };
    const reopen: Op[] = [
      ...r.writeAllow.filter((w) => inside(w)).map((w) => ({ p: w, deny: false, args: ['--bind', w, w] })),
      ...r.readAllow.filter((x) => inside(x)).map((x) => ({ p: x, deny: false, args: [inWritable(x) && !readOnly.some((ro) => under(x, ro)) ? '--bind' : '--ro-bind', x, x] })),
      ...readOnly.filter((x) => inside(x) && inWritable(x)).map((x) => ({ p: x, deny: false, args: ['--ro-bind', x, x] })),
    ].filter((o) => probe(o.p));
    // A deny nested in a re-masked one is already hidden, unless something above re-opened it.
    const masks: Op[] = remask
      .filter((d) => !inside(d) || reopen.some((o) => o.p !== d && under(d, o.p)))
      .map((d) => ({ p: d, deny: true, args: probe(d) === 'dir' ? ['--tmpfs', d, '--remount-ro', d] : ['--ro-bind', '/dev/null', d] }));
    for (const op of [...masks, ...reopen].sort((x, y) => x.p.length - y.p.length || Number(x.deny) - Number(y.deny))) a.push(...op.args);
  }

  a.push('--chdir', i.cwd);
  if (i.extraArgs?.length) a.push(...i.extraArgs);
  a.push('--', i.shell ?? '/bin/bash', '-c', i.command);
  return a;
}

function assertBwrapEnforceable(n: NetworkPolicy, opts: BwrapEnvironmentOptions): void {
  if (n.mode === 'allowlist' && !opts.allowUnenforcedNetworkAllowlist) {
    throw new Error(
      'BwrapEnvironment cannot enforce a network allowlist (direct egress would bypass the proxy). Use network { mode: "none" } or { mode: "all" }, or set allowUnenforcedNetworkAllowlist: true to accept advisory proxy-only enforcement.',
    );
  }
}

export class BwrapEnvironment extends SandboxedEnvironment {
  protected readonly backendLabel = 'Linux bubblewrap sandbox (bwrap)';
  protected tmpNote = '/tmp is a private tmpfs that is discarded after each command';
  private bwrapOpts: BwrapEnvironmentOptions;

  constructor(opts: BwrapEnvironmentOptions) {
    assertBwrapEnforceable(opts.network ?? { mode: 'none' }, opts);
    super(opts, 'bwrap');
    this.bwrapOpts = opts;
  }

  async setNetworkPolicy(policy: NetworkPolicy): Promise<void> {
    assertBwrapEnforceable(policy, this.bwrapOpts);
    await super.setNetworkPolicy(policy);
  }

  /** True when a `bwrap` binary is on PATH (does not check user-namespace permission; see preflight()). */
  static isAvailable(bwrapPath = 'bwrap'): boolean {
    if (process.platform !== 'linux') return false;
    const dirs = bwrapPath.includes('/') ? [''] : (process.env.PATH ?? '').split(path.delimiter);
    return dirs.some((d) => {
      try {
        fs.accessSync(d ? path.join(d, bwrapPath) : bwrapPath, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  }

  /** The argv a command would run with (for inspection/tests). */
  argsFor(command: string, cwd = this.cwd): string[] {
    this.ensureTmpDir(); // must exist to be bind-mounted
    return buildBwrapArgs({
      command,
      cwd: canonicalPath(cwd),
      shell: this.opts.shell,
      fs: this.resolvedFs,
      network: this.networkPolicy,
      unsharePid: this.bwrapOpts.unsharePid,
      unshareIpc: this.bwrapOpts.unshareIpc,
      readSystemPaths: this.bwrapOpts.readSystemPaths,
      extraArgs: this.bwrapOpts.extraArgs,
      probe: this.bwrapOpts.probe,
    });
  }

  protected wrap(command: string, cwd: string): [string, string[]] {
    return [this.bwrapOpts.bwrapPath ?? 'bwrap', this.argsFor(command, cwd)];
  }

  describe(): string {
    const base = super.describe();
    return this.networkPolicy.mode === 'allowlist' ? `${base}\nNOTE: the network allowlist is advisory here (proxy env vars only); direct connections are not blocked.` : base;
  }
}
