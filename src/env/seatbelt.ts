/**
 * SeatbeltEnvironment — macOS `sandbox-exec` (Seatbelt) sandbox for local commands.
 *
 * Why: Seatbelt is the rung-1 process-policy sandbox available on every Mac without
 * Docker; it is what Claude Code (srt) and Codex use on macOS, with ms startup and
 * real kernel enforcement (research/03 §1.1–1.2, §7.11 "macOS dev default").
 *
 * Profile (generated from FilesystemPolicy + NetworkPolicy, Codex base policy style):
 *  - `(deny default)`; allow process-exec/fork, same-sandbox signals/process-info,
 *    sysctl-read, a short list of mach services (user/group lookup — git's xcrun shim
 *    needs `opendirectoryd.membership` for confstr(DARWIN_USER_TEMP_DIR)), and
 *    /dev/null-style devices.
 *  - file-read per policy (later SBPL rules win, so entries are emitted from least to
 *    most specific); file-write only under writable roots + the session tmp dir;
 *    write-deny and protected paths denied; `file-write-unlink` denied on ancestors
 *    of protected paths inside writable roots so `mv .git .git2` can't sidestep
 *    `.git/hooks` protection (verified on macOS 15).
 *  - network: `none` → no network rules at all (DNS fails fast); `all` → network* +
 *    DNS/TLS mach services; `allowlist` → outbound only to the local EgressProxy port
 *    (Seatbelt can't filter hostnames), with HTTP(S)_PROXY/ALL_PROXY set for commands.
 *
 * Gotchas (srt/Codex): Go binaries verify TLS via `com.apple.trustd.agent`, allowed
 * only with `weakerNetworkIsolation` (a possible exfiltration channel); never allow
 * AppleEvents; `allowUnixSockets` for docker.sock is equivalent to host root.
 * In-process readFile/writeFile enforce the same policy (see sandboxed.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { canonicalPath, isWithin, type NetworkPolicy, type ResolvedFilesystemPolicy } from './policy.ts';
import { SandboxedEnvironment, type SandboxedEnvironmentOptions } from './sandboxed.ts';

export const SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec';

export interface SeatbeltEnvironmentOptions extends SandboxedEnvironmentOptions {
  sandboxExecPath?: string;
  /** Unix sockets commands may connect to (e.g. an ssh-agent socket). docker.sock ⇒ host root. */
  allowUnixSockets?: string[];
  /** Allow binding/listening on and connecting to localhost ports (dev servers). Also exposes other local services. Default false. */
  allowLocalBinding?: boolean;
  /** Allow trustd/SecurityServer lookups so Go TLS works under a proxy/allowlist (srt enableWeakerNetworkIsolation). Default false. */
  weakerNetworkIsolation?: boolean;
  /** System paths readable when `read.default` is 'deny'. */
  readSystemPaths?: string[];
  /** Raw SBPL rules appended at the end (they win over generated rules). */
  extraRules?: string[];
}

export const MACOS_SYSTEM_READ_PATHS: readonly string[] = [
  '/bin',
  '/sbin',
  '/usr',
  '/System',
  '/Library',
  '/private/etc',
  '/private/var/db/timezone',
  '/private/var/db/dyld',
  '/private/var/select',
  '/opt/homebrew',
  '/Applications/Xcode.app',
  '/dev',
];

export interface SeatbeltProfileInput {
  fs: ResolvedFilesystemPolicy;
  network: NetworkPolicy;
  /** Required in allowlist mode. */
  proxyPort?: number;
  allowUnixSockets?: string[];
  allowLocalBinding?: boolean;
  weakerNetworkIsolation?: boolean;
  readSystemPaths?: string[];
  extraRules?: string[];
}

/** SBPL string literal. */
export function sbplString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

const subpath = (p: string) => `(subpath ${sbplString(p)})`;
const literal = (p: string) => `(literal ${sbplString(p)})`;
const mach = (names: string[]) => `(allow mach-lookup ${names.map((n) => `(global-name ${sbplString(n)})`).join(' ')})`;

/** Generate a Seatbelt (SBPL) profile from a resolved policy. Pure; exported for tests and inspection. */
export function buildSeatbeltProfile(i: SeatbeltProfileInput): string {
  const r = i.fs;
  const L: string[] = ['(version 1)', '(deny default)', ''];
  L.push('; processes', '(allow process-exec)', '(allow process-fork)', '(allow signal (target same-sandbox))', '(allow process-info* (target same-sandbox))', '');
  L.push(
    '; system basics',
    '(allow sysctl-read)',
    '(allow user-preference-read)',
    '(allow ipc-posix-sem)',
    '(allow pseudo-tty)',
    mach([
      'com.apple.system.opendirectoryd.libinfo',
      'com.apple.system.opendirectoryd.membership',
      'com.apple.system.notification_center',
      'com.apple.system.logger',
      'com.apple.logd',
      'com.apple.PowerManagement.control',
    ]),
    `(allow file-read* file-write-data file-ioctl ${['/dev/null', '/dev/zero', '/dev/tty', '/dev/stdout', '/dev/stderr', '/dev/dtracehelper', '/dev/random', '/dev/urandom'].map(literal).join(' ')} (regex #"^/dev/fd/[0-9]+$"))`,
    '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
    '(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    '',
  );

  L.push('; filesystem: read');
  type Rule = { p: string; allow: boolean };
  const readRules: Rule[] = [...r.readAllow.map((p) => ({ p, allow: true })), ...r.readDeny.map((p) => ({ p, allow: false }))];
  if (r.readDefault === 'allow') {
    L.push('(allow file-read*)');
  } else {
    L.push('(allow file-read-metadata)', '(allow file-read-data (literal "/"))');
    const sys = (i.readSystemPaths ?? MACOS_SYSTEM_READ_PATHS).map((p) => canonicalPath(p));
    L.push(`(allow file-read* ${sys.map(subpath).join(' ')})`);
    for (const w of r.writeAllow) readRules.push({ p: w, allow: true });
  }
  // Least specific first: later rules take precedence, so the most specific entry wins; deny after allow on ties.
  readRules.sort((a, b) => a.p.length - b.p.length || Number(b.allow) - Number(a.allow));
  for (const rule of readRules) L.push(`(${rule.allow ? 'allow' : 'deny'} file-read* ${subpath(rule.p)})`);
  L.push('');

  L.push('; filesystem: write');
  if (r.writeAllow.length) L.push(`(allow file-write* ${r.writeAllow.map(subpath).join(' ')})`);
  if (r.writeDeny.length) L.push(`(deny file-write* ${r.writeDeny.map(subpath).join(' ')})`);
  if (r.protected.length) {
    L.push(`(deny file-write* ${r.protected.map(subpath).join(' ')})`);
    // Block rename/unlink of ancestors (inside writable roots) of protected paths: `mv .git x` would sidestep `.git/hooks`.
    const ancestors = new Set<string>();
    for (const p of r.protected) {
      for (const root of r.writeAllow) {
        if (!isWithin(p, root) || p === root) continue;
        for (let a = path.dirname(p); a !== root && isWithin(a, root); a = path.dirname(a)) ancestors.add(a);
      }
    }
    if (ancestors.size) L.push(`(deny file-write-unlink ${[...ancestors].sort().map(literal).join(' ')})`);
  }
  L.push('');

  L.push('; network');
  switch (i.network.mode) {
    case 'none':
      L.push('; mode none: no outbound network (DNS lookups fail immediately)');
      break;
    case 'all':
      L.push(
        '(allow network*)',
        '(allow system-socket)',
        mach([
          'com.apple.dnssd.service',
          'com.apple.SystemConfiguration.configd',
          'com.apple.SystemConfiguration.DNSConfiguration',
          'com.apple.networkd',
          'com.apple.trustd',
          'com.apple.trustd.agent',
          'com.apple.SecurityServer',
          'com.apple.ocspd',
        ]),
      );
      break;
    case 'allowlist':
      if (!i.proxyPort) throw new Error('buildSeatbeltProfile: allowlist mode requires proxyPort');
      L.push(`; mode allowlist: only the local egress proxy; hostnames are enforced by the proxy`, `(allow network-outbound (remote tcp ${sbplString(`localhost:${i.proxyPort}`)}))`);
      break;
  }
  if (i.network.mode !== 'all') {
    if (i.weakerNetworkIsolation) L.push(mach(['com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.SecurityServer']));
    if (i.allowLocalBinding) {
      L.push('(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))');
    }
  }
  for (const s of i.allowUnixSockets ?? []) L.push(`(allow network-outbound (remote unix-socket (path-literal ${sbplString(canonicalPath(s))})))`);
  if (i.extraRules?.length) L.push('', '; extra rules', ...i.extraRules);
  return L.join('\n') + '\n';
}

export class SeatbeltEnvironment extends SandboxedEnvironment {
  protected readonly backendLabel = 'macOS Seatbelt sandbox (sandbox-exec)';
  private seatbeltOpts: SeatbeltEnvironmentOptions;
  private cachedProfile: string | null = null;

  constructor(opts: SeatbeltEnvironmentOptions) {
    super(opts, 'seatbelt');
    this.seatbeltOpts = opts;
  }

  /** True on macOS when sandbox-exec is present. */
  static isAvailable(sandboxExecPath = SANDBOX_EXEC_PATH): boolean {
    if (process.platform !== 'darwin') return false;
    try {
      fs.accessSync(sandboxExecPath, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** The SBPL profile commands currently run under (allowlist mode needs the proxy started: call after exec or `start()`). */
  get profile(): string {
    if (!this.cachedProfile) {
      if (this.networkPolicy.mode === 'allowlist' && !this.proxyPort) throw new Error('SeatbeltEnvironment.profile: allowlist mode needs the egress proxy running; call `await env.start()` first');
      this.cachedProfile = buildSeatbeltProfile({
        fs: this.resolvedFs,
        network: this.networkPolicy,
        proxyPort: this.proxyPort,
        allowUnixSockets: this.seatbeltOpts.allowUnixSockets,
        allowLocalBinding: this.seatbeltOpts.allowLocalBinding,
        weakerNetworkIsolation: this.seatbeltOpts.weakerNetworkIsolation,
        readSystemPaths: this.seatbeltOpts.readSystemPaths,
        extraRules: this.seatbeltOpts.extraRules,
      });
    }
    return this.cachedProfile;
  }

  /** Start background pieces (the egress proxy in allowlist mode) eagerly. */
  async start(): Promise<void> {
    await this.ensureProxy();
  }

  protected onPolicyChange(): void {
    this.cachedProfile = null;
  }

  protected wrap(command: string, _cwd: string): [string, string[]] {
    const shell = this.opts.shell ?? '/bin/bash';
    return [this.seatbeltOpts.sandboxExecPath ?? SANDBOX_EXEC_PATH, ['-p', this.profile, shell, '-c', command]];
  }
}
