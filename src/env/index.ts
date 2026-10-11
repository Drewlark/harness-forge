/**
 * Environment port implementations — where tools act.
 *
 * Isolation ladder (research/03 §1.1): memory (tests) → local (none) → seatbelt /
 * bwrap (process policy / namespaces; FS + network isolation are both required) →
 * docker (container) → remote (microVM / cloud sandbox). Worktrees and directory
 * snapshots add cheap fork/rollback for local state. `runEnvironmentConformance`
 * holds every provider to the same contract (§7.12); `bestLocalEnvironment` picks the
 * strongest backend that actually works on this machine.
 */
export { MemoryEnvironment, type FakeExec } from './memory.ts';
export { LocalEnvironment, spawnCapture, canSpawnProcesses, type LocalEnvironmentOptions, type ProcessSpawner, type SpawnProcessOptions } from './local.ts';
export {
  DEFAULT_PROTECTED_PATHS,
  DEFAULT_SENSITIVE_READ_DENY,
  SHELL_RC_FILES,
  canonicalPath,
  checkDelete,
  checkHost,
  checkRead,
  checkWrite,
  describeFilesystemPolicy,
  describeNetworkPolicy,
  expandHome,
  isWithin,
  matchHostPattern,
  parseHostPattern,
  readOnlyPolicy,
  resolveFilesystemPolicy,
  resolvePolicyPath,
  validateNetworkPolicy,
  workspaceWritePolicy,
  type EgressDecision,
  type FilesystemPolicy,
  type HostPattern,
  type NetworkPolicy,
  type PolicyDecision,
  type ResolvedFilesystemPolicy,
  type SandboxPolicy,
} from './policy.ts';
export { EgressProxy, isPrivateAddress, proxyEnv, type EgressLogEntry, type EgressProxyOptions } from './proxy.ts';
export { SandboxedEnvironment, SandboxPolicyError, type SandboxedEnvironmentOptions } from './sandboxed.ts';
export { MACOS_SYSTEM_READ_PATHS, SANDBOX_EXEC_PATH, SeatbeltEnvironment, buildSeatbeltProfile, sbplString, type SeatbeltEnvironmentOptions, type SeatbeltProfileInput } from './seatbelt.ts';
export { BwrapEnvironment, LINUX_SYSTEM_READ_PATHS, buildBwrapArgs, type BwrapArgsInput, type BwrapEnvironmentOptions, type PathProbe } from './bwrap.ts';
export { DockerEnvironment, defaultCommandRunner, type CommandRunner, type CommandRunOptions, type DockerEnvironmentOptions } from './docker.ts';
export {
  WorktreeEnvironment,
  createWorktree,
  git,
  type CreateWorktreeOptions,
  type GitIdentity,
  type MergeOptions,
  type MergeResult,
  type MergeStrategy,
  type WorktreeEnvironmentOptions,
  type WorktreeInfo,
} from './worktree.ts';
export { DEFAULT_SNAPSHOT_STORE, cloneDir, removeSnapshot, restoreDir, snapshotDir, withSnapshots, type CloneMethod, type SnapshotCapable, type WithSnapshotsOptions } from './snapshot.ts';
export {
  InMemorySandboxClient,
  RemoteEnvironment,
  type FakeExecHandler,
  type FakeSandbox,
  type RemoteEnvironmentOptions,
  type RemoteExecRequest,
  type RemoteExecResponse,
  type RemoteSandboxClient,
  type RemoteSandboxHandle,
  type RemoteSandboxSpec,
} from './remote.ts';
export { formatConformanceReport, runEnvironmentConformance, type CheckStatus, type ConformanceCheck, type ConformanceOptions, type ConformanceReport } from './conformance.ts';
export { bestLocalEnvironment, preflight, type BackendStatus, type BestLocalEnvironment, type BestLocalEnvironmentOptions, type PreflightReport } from './detect.ts';
