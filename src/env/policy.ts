/**
 * Sandbox policies — `FilesystemPolicy` + `NetworkPolicy`, compiled by each
 * sandboxed Environment (Seatbelt, bubblewrap, Docker) into its native form.
 *
 * Why: filesystem and network isolation are BOTH required. With only fs isolation
 * the agent can still exfiltrate what it reads; with only network isolation it can
 * backdoor shell rc files / git hooks to escape later (srt + Claude Code sandboxing
 * docs, research/03 §1.1). Shapes follow research/03 §7.3, trimmed to what we can
 * enforce locally.
 *
 * Semantics (srt rule semantics, research/03 §1.4):
 *  - read:  `default` applies unless a more specific `allow`/`deny` entry matches;
 *           the most specific (longest) entry wins, ties go to deny.
 *  - write: deny-by-default; only under `allow` roots; `deny` beats `allow`.
 *  - protected: always read-only, even inside writable roots. `'default'` ⇒
 *           DEFAULT_PROTECTED_PATHS (git config/pointer metadata — GIT_PROTECTED_PATHS —,
 *           shell rc files, .mcp.json, .claude/, .codex/, .agents/, .vscode/, …). Relative
 *           entries apply under EVERY writable root; `~/` and absolute entries apply as-is.
 *           A root's `.git` itself is protected when it is a gitdir-pointer file or absent.
 *  - network: `none` | `all` | `allowlist` (hostname patterns enforced by a proxy,
 *           because Seatbelt/Landlock only see ports — research/03 §1.2, §1.7).
 *           Patterns: `example.com` exact, `*.example.com` subdomains only,
 *           `**.example.com` apex + subdomains, optional `:port`. A bare `*` is
 *           rejected (Codex network-proxy); use `{mode:'all'}` instead.
 *
 * Paths are literal (no globs): srt's Linux backend only takes literal paths, and a
 * policy must mean the same thing on every backend. All paths are canonicalized
 * (realpath of the longest existing prefix) because Seatbelt matches real paths
 * (/tmp → /private/tmp on macOS) and symlinks must not bypass checks.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FilesystemPolicy {
  read: { default: 'allow' | 'deny'; allow?: string[]; deny?: string[] };
  write: { allow: string[]; deny?: string[] };
  protected?: 'default' | string[];
}

export type NetworkPolicy =
  | { mode: 'none' }
  | { mode: 'all' }
  | {
      mode: 'allowlist';
      allow: string[];
      deny?: string[];
      /**
       * Allow allowlisted hostnames that resolve to private/loopback/link-local addresses.
       * Default false (DNS-rebinding protection, Codex network-proxy). Allow entries that
       * are IP literals or `localhost` are always permitted to reach that address.
       */
      allowPrivateAddresses?: boolean;
    };

export interface SandboxPolicy {
  filesystem?: FilesystemPolicy;
  network?: NetworkPolicy;
}

/** Shell startup files: writing them is a classic persistence/escape vector. */
export const SHELL_RC_FILES: readonly string[] = [
  '.bashrc',
  '.bash_profile',
  '.bash_login',
  '.bash_logout',
  '.profile',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.zlogout',
  '.gitconfig',
];

/**
 * Git metadata the agent must not write: everything git reads as configuration or as
 * a pointer to another git dir, so a planted value can't make the HOST's next `git status`
 * run agent code (core.fsmonitor, hooks, a `commondir` pointing at an agent-written
 * config, a linked worktree's `config.worktree`/`gitdir`, submodule git dirs with their
 * own config/hooks). Everything git writes during normal work stays writable: objects/,
 * refs/, logs/, index, HEAD, packed-refs, ORIG_HEAD/FETCH_HEAD/MERGE_*, COMMIT_EDITMSG,
 * rebase-merge/, sequencer/ — so add/commit/checkout/stash/merge/rebase work in the sandbox.
 *
 * A deny-list rather than Codex's "all of .git read-only + carve-outs" because carve-outs
 * would need writable *non-existent* paths (index.lock, HEAD.lock, …) that bubblewrap
 * can't bind. Plus: when a writable root's `.git` is a FILE (linked worktree/submodule
 * gitdir pointer) or doesn't exist, `.git` itself is protected (see resolveFilesystemPolicy),
 * so the agent can't repoint or plant a git dir. Not covered: `.git` in subdirectories,
 * and `exec` lines in an in-progress rebase todo (run only if the host continues that rebase).
 */
export const GIT_PROTECTED_PATHS: readonly string[] = [
  '.git/hooks',
  '.git/config',
  '.git/config.worktree',
  '.git/commondir',
  '.git/info',
  '.git/worktrees',
  '.git/modules',
];

/** Always write-protected paths (srt mandatory denies + Codex `.git`/`.codex`/`.agents`). */
export const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  ...GIT_PROTECTED_PATHS,
  ...SHELL_RC_FILES,
  ...SHELL_RC_FILES.map((f) => `~/${f}`),
  '~/.ssh',
  '.mcp.json',
  '.claude',
  '.codex',
  '.agents',
  '.vscode',
  '.idea',
];

/** Credential stores denied for reading by `workspaceWritePolicy()` (srt example denies ~/.ssh). */
export const DEFAULT_SENSITIVE_READ_DENY: readonly string[] = [
  '~/.ssh',
  '~/.aws',
  '~/.gnupg',
  '~/.kube',
  '~/.azure',
  '~/.config/gcloud',
  '~/.docker/config.json',
  '~/.netrc',
  '~/.git-credentials',
];

/** Workspace-write default: read everything except credential stores, write only the workspace, no network. */
export function workspaceWritePolicy(opts: { extraWrite?: string[]; denyRead?: string[]; protected?: 'default' | string[] } = {}): FilesystemPolicy {
  return {
    read: { default: 'allow', deny: [...DEFAULT_SENSITIVE_READ_DENY, ...(opts.denyRead ?? [])] },
    write: { allow: ['.', ...(opts.extraWrite ?? [])] },
    protected: opts.protected ?? 'default',
  };
}

/** Read-only: nothing is writable except the sandbox's private session tmp dir. */
export function readOnlyPolicy(opts: { denyRead?: string[] } = {}): FilesystemPolicy {
  return { read: { default: 'allow', deny: [...DEFAULT_SENSITIVE_READ_DENY, ...(opts.denyRead ?? [])] }, write: { allow: [] }, protected: 'default' };
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/** Expand a leading `~` to the home directory. */
export function expandHome(p: string, home: string = os.homedir()): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

/** Resolve `~` and relative paths (against `cwd`) to an absolute, normalized path. */
export function resolvePolicyPath(p: string, cwd: string, home: string = os.homedir()): string {
  return path.resolve(cwd, expandHome(p, home));
}

/**
 * Canonical real path: realpath of the longest existing prefix + the remaining
 * (not-yet-existing) segments. Resolves symlinks and macOS /tmp → /private/tmp.
 */
export function canonicalPath(p: string): string {
  let abs = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(abs);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(abs);
      if (parent === abs) return path.join(abs, ...rest.reverse());
      rest.push(path.basename(abs));
      abs = parent;
    }
  }
}

/** True when `child` equals `parent` or lies inside it (both absolute, normalized). */
export function isWithin(child: string, parent: string): boolean {
  if (parent === path.sep) return child.startsWith(path.sep);
  return child === parent || child.startsWith(parent + path.sep);
}

// ---------------------------------------------------------------------------
// Resolution + decisions
// ---------------------------------------------------------------------------

export interface ResolvedFilesystemPolicy {
  readDefault: 'allow' | 'deny';
  readAllow: string[];
  readDeny: string[];
  /** Canonical writable roots (policy allow roots + sandbox-provided extras such as the session tmp dir). */
  writeAllow: string[];
  writeDeny: string[];
  /** Canonical protected paths (read-only even inside writable roots). */
  protected: string[];
}

export interface ResolveFsOptions {
  cwd: string;
  home?: string;
  /** Extra writable roots added by the sandbox itself (session tmp dir). */
  extraWriteRoots?: string[];
}

const uniq = (xs: string[]) => [...new Set(xs)];

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function resolveFilesystemPolicy(policy: FilesystemPolicy, o: ResolveFsOptions): ResolvedFilesystemPolicy {
  const home = o.home ?? os.homedir();
  const res = (p: string) => canonicalPath(resolvePolicyPath(p, o.cwd, home));
  const writeAllow = uniq([...policy.write.allow.map(res), ...(o.extraWriteRoots ?? []).map((p) => canonicalPath(p))]);
  const protectedEntries = policy.protected === undefined || policy.protected === 'default' ? DEFAULT_PROTECTED_PATHS : policy.protected;
  const prot: string[] = [];
  for (const entry of protectedEntries) {
    if (entry.startsWith('~') || path.isAbsolute(entry)) prot.push(res(entry));
    else for (const root of writeAllow) prot.push(canonicalPath(path.join(root, entry)));
  }
  // A `.git` FILE is a gitdir pointer (linked worktree/submodule): rewriting it, or creating
  // one where there is no repo, points the host's git at an agent-written config.
  if (protectedEntries.some((e) => e === '.git' || e.startsWith('.git/'))) {
    for (const root of writeAllow) {
      const dotGit = path.join(root, '.git');
      if (!isDirectory(dotGit)) prot.push(canonicalPath(dotGit));
    }
  }
  return {
    readDefault: policy.read.default,
    readAllow: uniq((policy.read.allow ?? []).map(res)),
    readDeny: uniq((policy.read.deny ?? []).map(res)),
    writeAllow,
    writeDeny: uniq((policy.write.deny ?? []).map(res)),
    protected: uniq(prot),
  };
}

export type PolicyDecision = { allowed: true } | { allowed: false; reason: string };

function longestMatch(p: string, roots: string[]): number {
  let best = -1;
  for (const r of roots) if (isWithin(p, r) && r.length > best) best = r.length;
  return best;
}

/** Read decision for a canonical absolute path (most specific entry wins, ties deny). */
export function checkRead(r: ResolvedFilesystemPolicy, absPath: string): PolicyDecision {
  const p = canonicalPath(absPath);
  const a = longestMatch(p, r.readAllow);
  const d = longestMatch(p, r.readDeny);
  if (d >= 0 && d >= a) return { allowed: false, reason: `reading ${p} is denied by the sandbox read policy` };
  if (a >= 0 || r.readDefault === 'allow') return { allowed: true };
  // Writable roots are implicitly readable.
  if (longestMatch(p, r.writeAllow) >= 0) return { allowed: true };
  return { allowed: false, reason: `reading ${p} is outside the readable paths (${r.readAllow.join(', ') || 'none'})` };
}

/** Write decision for an absolute path: under a writable root, not denied, not protected. */
export function checkWrite(r: ResolvedFilesystemPolicy, absPath: string): PolicyDecision {
  const p = canonicalPath(absPath);
  const prot = r.protected.find((x) => isWithin(p, x));
  if (prot) return { allowed: false, reason: `${prot} is a protected path (read-only even inside the workspace)` };
  const deny = r.writeDeny.find((x) => isWithin(p, x));
  if (deny) return { allowed: false, reason: `writes under ${deny} are denied by the sandbox write policy` };
  if (longestMatch(p, r.writeAllow) < 0) {
    return { allowed: false, reason: `${p} is outside the writable roots (${r.writeAllow.join(', ') || 'none'})` };
  }
  return { allowed: true };
}

/** Delete/rename decision: a write to the path that must also not contain a protected path. */
export function checkDelete(r: ResolvedFilesystemPolicy, absPath: string): PolicyDecision {
  const w = checkWrite(r, absPath);
  if (!w.allowed) return w;
  const p = canonicalPath(absPath);
  const inner = r.protected.find((x) => x !== p && isWithin(x, p));
  if (inner) return { allowed: false, reason: `${p} contains the protected path ${inner}` };
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Network helpers
// ---------------------------------------------------------------------------

export interface HostPattern {
  /** Lowercased host (no brackets for IPv6). */
  host: string;
  kind: 'exact' | 'subdomains' | 'apex+subdomains';
  port?: number;
}

/** Parse "api.github.com", "*.npmjs.org", "**.openai.com", "[::1]:443", "localhost:8080". */
export function parseHostPattern(pattern: string): HostPattern {
  let s = pattern.trim().toLowerCase();
  if (!s || s === '*' || s === '**') throw new Error(`host pattern "${pattern}" is too broad; use { mode: 'all' } for unrestricted network`);
  let port: number | undefined;
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (v6) {
    return { host: v6[1], kind: 'exact', port: v6[2] ? Number(v6[2]) : undefined };
  }
  const m = /^(.*):(\d+)$/.exec(s);
  if (m && !m[1].includes(':')) {
    s = m[1];
    port = Number(m[2]);
  }
  s = s.replace(/\.$/, '');
  if (s.startsWith('**.')) return { host: s.slice(3), kind: 'apex+subdomains', port };
  if (s.startsWith('*.')) return { host: s.slice(2), kind: 'subdomains', port };
  if (s.includes('*')) throw new Error(`host pattern "${pattern}": wildcards are only supported as a leading "*." or "**." label`);
  return { host: s, kind: 'exact', port };
}

export function matchHostPattern(pattern: string | HostPattern, host: string, port?: number): boolean {
  const p = typeof pattern === 'string' ? parseHostPattern(pattern) : pattern;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (p.port !== undefined && port !== undefined && p.port !== port) return false;
  switch (p.kind) {
    case 'exact':
      return h === p.host;
    case 'subdomains':
      return h.endsWith('.' + p.host);
    case 'apex+subdomains':
      return h === p.host || h.endsWith('.' + p.host);
  }
}

export interface EgressDecision {
  allowed: boolean;
  reason: string;
  /** The allow pattern that matched (when allowed). */
  matched?: string;
}

/**
 * Hostname-level network decision (before DNS). Deny patterns win over allow patterns.
 * A `host:port` allow entry opens that port only, so with no port in hand it matches nothing
 * (it must not grant every port); a port-bound deny entry still matches an unknown port.
 */
export function checkHost(policy: NetworkPolicy, host: string, port?: number): EgressDecision {
  if (policy.mode === 'none') return { allowed: false, reason: 'network access is disabled (mode none)' };
  if (policy.mode === 'all') return { allowed: true, reason: 'network mode all' };
  const denied = (policy.deny ?? []).find((p) => matchHostPattern(p, host, port));
  if (denied) return { allowed: false, reason: `host ${host} matches deny pattern "${denied}"` };
  const matched = policy.allow.find((p) => matchHostPattern(p, host, port) && (port !== undefined || parseHostPattern(p).port === undefined));
  if (!matched) return { allowed: false, reason: `host ${host}${port ? `:${port}` : ''} is not in the network allowlist (${policy.allow.join(', ') || 'empty'})` };
  return { allowed: true, reason: `matches "${matched}"`, matched };
}

/** Validate a network policy early (fail closed on malformed patterns). */
export function validateNetworkPolicy(policy: NetworkPolicy): void {
  if (policy.mode !== 'allowlist') return;
  for (const p of [...policy.allow, ...(policy.deny ?? [])]) parseHostPattern(p);
}

// ---------------------------------------------------------------------------
// Descriptions (for prompts)
// ---------------------------------------------------------------------------

function tilde(p: string, home: string): string {
  return isWithin(p, home) && home !== path.sep ? '~' + p.slice(home.length) : p;
}

export function describeFilesystemPolicy(r: ResolvedFilesystemPolicy, opts: { cwd?: string; home?: string; maxProtected?: number } = {}): string {
  const home = canonicalPath(opts.home ?? os.homedir());
  const t = (p: string) => tilde(p, home);
  const parts: string[] = [];
  if (r.readDefault === 'allow') {
    parts.push(`read: allowed everywhere${r.readDeny.length ? ` except ${r.readDeny.map(t).join(', ')}` : ''}`);
  } else {
    parts.push(`read: only ${[...r.readAllow, ...r.writeAllow].map(t).join(', ') || 'nothing'} (plus system directories)`);
  }
  parts.push(`write: only under ${r.writeAllow.map(t).join(', ') || 'nothing'}${r.writeDeny.length ? ` (denied: ${r.writeDeny.map(t).join(', ')})` : ''}`);
  if (r.protected.length) {
    const names = uniq(r.protected.map((p) => {
      const root = r.writeAllow.find((w) => isWithin(p, w) && p !== w);
      return root ? path.relative(root, p) : t(p);
    }));
    const max = opts.maxProtected ?? 12;
    parts.push(`read-only protected paths: ${names.slice(0, max).join(', ')}${names.length > max ? `, … (${names.length - max} more)` : ''}`);
  }
  return parts.join('; ');
}

export function describeNetworkPolicy(n: NetworkPolicy): string {
  switch (n.mode) {
    case 'none':
      return 'network: disabled (all outbound connections fail)';
    case 'all':
      return 'network: unrestricted';
    case 'allowlist':
      return `network: only via the sandbox HTTP(S) proxy to ${n.allow.join(', ') || 'no hosts'}${n.deny?.length ? ` (denied: ${n.deny.join(', ')})` : ''}; other hosts get HTTP 403 from the proxy`;
  }
}
