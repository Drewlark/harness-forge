# 03 — Execution Environments, Sandboxes, Protocols, Durable Execution & Observability

*Research date: 2026-09-14. Scope: the "outside" of an agent harness, meaning where tools run, how the harness talks to other systems, how runs survive crashes, and how runs get recorded. Written for a componentized toolkit that assembles custom harnesses on demand.*

**How to read the sources.** Official docs, specs and GitHub source are cited inline. Third-party benchmark or pricing numbers are labelled **(3p)** and should be re-checked before anyone relies on them. Features marked beta or "Development" in their own docs are flagged, because many of these interfaces changed in the last 12 months.

---

## 0. Executive summary

1. **Local sandboxing has settled on "OS policy + egress proxy."** Anthropic's `sandbox-runtime` (srt), which powers Claude Code, and OpenAI's Codex CLI now use the same design. On macOS a Seatbelt (`sandbox-exec`) profile is generated per command. On Linux, bubblewrap bind-mounts give a read-only root with writable roots, and seccomp blocks raw sockets. All network traffic goes through a host-side HTTP/SOCKS5 proxy that enforces a domain allowlist and can optionally terminate TLS to inject or mask credentials ([srt README](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/README.md), [Codex linux-sandbox](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md), [codex-network-proxy](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/README.md)). **This is the best default on macOS without Docker:** no daemon, near-zero startup time, and real enforcement for filesystem writes and egress. Its limits: it shares the host kernel and cannot snapshot or fork.
2. **Cloud sandboxes now share a common API surface:** `create → exec/files → snapshot → fork/resume → network-policy update → destroy`. Vercel Sandbox has `Sandbox.fork`, auto-snapshots on stop, and a NetworkPolicy that can inject headers per domain ([SDK ref](https://vercel.com/docs/sandbox/sdk-reference)). Daytona graduated copy-on-write fork and snapshot to stable in July 2026 ([changelog](https://www.daytona.io/changelog/stable-sandbox-fork-and-snapshot-creation)). E2B pause/resume keeps memory as well as disk ([3p summary](https://www.marktechpost.com/2026/08/27/best-agent-sandboxes-2026-cold-start-pricing-network-policy/)). Morph branches running VMs ([docs](https://cloud.morph.so/docs/documentation/instances/branch)). Fly Sprites are persistent VMs with about 1s checkpoint/restore ([Sprites](https://fly.io/sprites/checkpoint-restore/)). Isolation ranges from gVisor (Modal) and containers (Cloudflare) to Firecracker/Kata microVMs (E2B, Vercel, Northflank, Sprites).
3. **Normalized interfaces already exist and are worth copying.** Harbor's `BaseEnvironment` plus `EnvironmentCapabilities` flags have more than 25 provider adapters ([base.py](https://github.com/harbor-framework/harbor/blob/main/src/harbor/environments/base.py)). The OpenAI Agents SDK has `SandboxClient` / `Manifest` / `Capabilities`, with Unix-local, Docker, E2B, Modal, Daytona, Cloudflare, Vercel, Runloop and Blaxel clients ([docs](https://github.com/openai/openai-agents-python/blob/main/docs/sandbox/clients.md)). Temporal's integration runs every sandbox call (`exec`, `read`, `write`, PTY) as a durable activity ([README](https://github.com/temporalio/sdk-python/blob/main/temporalio/contrib/openai_agents/README.md)).
4. **The MCP 2026-07-28 revision is a breaking redesign.** It removes the `initialize` handshake and `Mcp-Session-Id`, so every request carries its version and capabilities in `_meta`. It adds `server/discover`. Server-to-client requests (sampling, elicitation, roots) are replaced by *Multi Round-Trip Requests*: the server returns `resultType: "input_required"` and the client retries. Tasks moved out of core into the `io.modelcontextprotocol/tasks` extension (`tasks/get`, `tasks/update`, `tasks/cancel`). **Sampling, Roots and Logging are deprecated** ([changelog](https://modelcontextprotocol.io/specification/latest/changelog)). Official extensions now include MCP Apps (`ui://` HTML in sandboxed iframes), Tasks, Skills-over-MCP, and auth extensions ([extensions](https://modelcontextprotocol.io/docs/extensions/overview)). A toolkit's MCP client must support 2025-06-18, 2025-11-25 and 2026-07-28 servers side by side.
5. **The other protocols each own one edge of the harness:**
   - **ACP** (Zed's Agent Client Protocol): editor ↔ agent, JSON-RPC over stdio ([protocol](https://agentclientprotocol.com/protocol/overview)).
   - **AG-UI:** agent ↔ web frontend event stream, covering lifecycle, text, tool calls, JSON-Patch state deltas, reasoning, subagents and interrupts ([events](https://docs.ag-ui.com/concepts/events)).
   - **A2A 1.0:** agent ↔ remote agent, with Agent Cards and Task states including `INPUT_REQUIRED`/`AUTH_REQUIRED`, over JSON-RPC, gRPC or REST ([spec](https://a2a-protocol.org/latest/specification/)).
   - **Agent Skills:** portable `SKILL.md` packages ([spec](https://agentskills.io/specification)).
   - **AGENTS.md:** repo instructions ([agents.md](https://agents.md/)).
6. **RL/eval environments have converged on "task = container image + instruction + verifier writing a reward file."**
   - **Harbor** (from the Terminal-Bench team): `task.toml`, `instruction.md`, `environment/Dockerfile`, `tests/test.sh` writing `/logs/verifier/reward.{txt,json}`, plus network modes `public | no-network | allowlist` ([tasks](https://www.harborframework.com/docs/tasks)).
   - **Prime Intellect verifiers v1** splits the problem into *Taskset × Harness × Runtime → Trace*. It records runs with a model-API **interception server**, so it can trace unmodified harnesses like Claude Code and Codex ([architecture](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/architecture.md)).
   - **OpenEnv** keeps a Gym-style `reset/step/state` over HTTP ([HF docs](https://huggingface.co/docs/openenv/index)).
7. **Durable execution systems all do one thing for agents:** each LLM call and side-effecting tool call is recorded once as a journaled step and never re-run on replay. Waits for humans and long sleeps become durable primitives. The systems differ in replay model and hosting:
   - Temporal: activities, signals/updates, Continue-As-New.
   - Restate: `ctx.run`, awakeables.
   - DBOS: Postgres/SQLite-backed `@DBOS.step`.
   - Inngest: `step.ai.infer` offloads inference so serverless functions don't pay while waiting.
   - Cloudflare: Workflows `step.do/sleep/waitForEvent` plus the Agents SDK on Durable Objects.
   - Vercel Workflow: `"use workflow"`/`"use step"` with event-log replay.
   - LangGraph: checkpointers, `interrupt()`/`Command(resume=…)`.
   
   **Sandboxes are external state that replay cannot rebuild.** The journal must store environment handles and snapshot IDs, and environment operations must be idempotent.
8. **OpenTelemetry GenAI conventions are the right internal trace schema, but they are still "Development" status** and have moved to their own repo ([semantic-conventions-genai](https://github.com/open-telemetry/semantic-conventions-genai)).
   - Span names: `invoke_agent {agent}`, `invoke_workflow {workflow}`, `plan`, `{operation} {model}` for inference, `execute_tool {tool}`.
   - Token usage covers cache read/write and reasoning tokens.
   - MCP has its own span conventions, and trace context travels in MCP `_meta`.
   - Langfuse, Phoenix (via OpenInference), Braintrust, LangSmith and Logfire all ingest OTel.
   
   For RL/SFT, also emit **ATIF** (Harbor's Agent Trajectory Interchange Format v1.8), which stores token IDs and logprobs per step ([ATIF](https://www.harborframework.com/docs/agents/trajectory-format)).
9. **Browser and computer use split into two observation styles.** Accessibility-tree refs are cheap, text-only and stable. Screenshots with coordinates are universal. Anthropic now ships separate `browser_toolset_20260801` (31 member tools, `[ref_N]` targeting, client-hosted browser) and `computer_toolset_20260801` (17 members, screenshot-pixel coordinates) ([browser](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool), [computer](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)). OpenAI's `computer` tool batches an `actions[]` array per `computer_call` ([guide](https://developers.openai.com/api/docs/guides/tools-computer-use)). Playwright MCP, Stagehand v3 (CDP-native) and browser-use sit on top of CDP.
10. **Recommended architecture for the toolkit** (details in §7):
    - an `EnvironmentProvider` registry with capability flags
    - a single `NetworkPolicy`/`FilesystemPolicy` model compiled per backend (Seatbelt SBPL, bwrap args, proxy config, E2B `allowOut`, Vercel `networkPolicy`)
    - a `Journal` port with in-memory, SQLite, Temporal and Restate adapters
    - a `Tracer` that emits OTel GenAI spans plus ATIF
    - a `ModelGateway` that doubles as the interception point
    - an `ApprovalBroker` that unifies MCP input-required/elicitation, ACP `session/request_permission`, AG-UI interrupts, A2A `INPUT_REQUIRED` and durable waits.

---

## 1. Sandboxes

### 1.1 Isolation ladder and threat model

The threats for agent execution are prompt-injected or mistaken commands, supply-chain code (`npm install` postinstall scripts), and exfiltration of secrets. As both Claude Code's and srt's docs stress, **filesystem and network isolation are both required**. With only filesystem isolation, the agent can still exfiltrate what it can read. With only network isolation, it can backdoor shell rc files or `$PATH` to escape later ([Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing)).

| Rung | Mechanism | Kernel shared? | Typical start | Snapshot/fork | macOS without Docker? |
|---|---|---|---|---|---|
| 0 | None (`UnixLocalSandboxClient`, env scrubbing only) | yes | 0 | no | yes |
| 1 | Process policy: Seatbelt (macOS), Landlock + seccomp (Linux) | yes | ~ms | no | **yes (Seatbelt)** |
| 2 | Namespaces: bubblewrap, containers (Docker/Podman) | yes | 10–500 ms | image layers only | no (containers need a Linux VM) |
| 3 | User-space kernel: gVisor `runsc` | partially (Sentry intercepts syscalls) | ~50–100 ms (3p) | via checkpoint | no |
| 4 | MicroVM: Firecracker, Kata/Cloud Hypervisor, Docker Sandboxes' own VMM, Apple `container` (one VM per container) | no | ~125 ms boot for Firecracker; 1–2 s with container init (3p) | yes (memory + disk) | Apple `container` (macOS 26, Apple silicon) or Docker Sandboxes |
| 5 | Remote sandbox (E2B, Daytona, Modal, Vercel, Cloudflare, …) | n/a | 0.3–5 s TTI (3p) | provider-dependent | yes (network only) |

Startup figures come from [Northflank](https://northflank.com/blog/kata-containers-vs-gvisor) and [manveerc](https://manveerc.substack.com/p/ai-agent-sandboxing-guide) **(3p)**. Treat them as orders of magnitude only.

### 1.2 macOS: Seatbelt (`sandbox-exec`)

Apple marks `sandbox-exec` as deprecated, but it still works, and it is what both Claude Code and Codex use on macOS. A profile is written in SBPL, a Scheme-like language. Later rules take precedence over earlier ones, and the profile can take parameters (`-D KEY=value` → `(param "KEY")`). Codex's base policy starts closed-by-default and was adapted from Chrome's renderer sandbox ([seatbelt_base_policy.sbpl](https://github.com/openai/codex/blob/main/codex-rs/sandboxing/src/seatbelt_base_policy.sbpl)):

```scheme
(version 1)
(deny default)
(allow process-exec)
(allow process-fork)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow file-write-data (require-all (path "/dev/null") (vnode-type CHARACTER-DEVICE)))
(allow sysctl-read (sysctl-name "hw.activecpu") ...)
```

When network access is on, Codex adds a separate policy file. It allows `AF_SYSTEM` sockets and `mach-lookup` for `com.apple.SecurityServer`, `com.apple.trustd.agent`, DNS configuration and similar services, and codex-core injects proxy-specific allow rules at runtime ([seatbelt_network_policy.sbpl](https://github.com/openai/codex/blob/main/codex-rs/sandboxing/src/seatbelt_network_policy.sbpl)). A minimal workspace-write profile for a toolkit looks like this:

```scheme
(version 1)
(deny default)
(allow process-exec process-fork)
(allow signal (target same-sandbox))
(allow file-read*)                                   ; narrow further with denies below
(deny  file-read* (subpath (param "HOME_SSH")))
(allow file-write* (subpath (param "WORKSPACE")) (subpath (param "SESSION_TMP")))
(deny  file-write* (subpath (string-append (param "WORKSPACE") "/.git/hooks")))
(allow network-outbound (remote tcp "localhost:3128") (remote tcp "localhost:8081")) ; proxies only
```

Run it with `sandbox-exec -f ws.sb -D WORKSPACE=$PWD -D SESSION_TMP=$T -D HOME_SSH=$HOME/.ssh -- /bin/bash -lc "$CMD"`.

**macOS-specific gotchas** (from srt and Codex):
- Seatbelt cannot filter by domain name. It can only restrict connections to localhost ports, so domain filtering needs a proxy.
- Go binaries verify TLS through `com.apple.trustd.agent`. srt re-enables it only under `enableWeakerNetworkIsolation`, and flags that as a possible exfiltration channel.
- `allowAppleEvents` defeats isolation, because a sandboxed command could launch other apps.
- Seatbelt profiles accept globs, but srt's Linux backend only takes literal paths.
- Violations can be streamed live with `log stream --predicate 'process == "sandbox-exec"'` ([srt README](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/README.md)).

### 1.3 Linux: bubblewrap, Landlock, seccomp

- **bubblewrap (`bwrap`)** uses unprivileged user namespaces. Codex now defaults to it (Landlock is the legacy fallback, enabled with `features.use_legacy_landlock = true`) ([Codex linux-sandbox](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md)):
  - `--ro-bind / /` makes the filesystem read-only.
  - `--bind <root> <root>` layers writable roots on top.
  - Protected subpaths such as `.git`, resolved `gitdir:` and `.codex` are re-applied read-only.
  - `PR_SET_NO_NEW_PRIVS` is set and a seccomp network filter is installed in-process.
  - Overlapping rules are applied in order of path specificity, so `/repo=write, /repo/a=none, /repo/a/b=write` works.
  - Ubuntu 24.04+ AppArmor blocks unprivileged user namespaces by default, so users must allow bwrap first ([Claude Code docs](https://code.claude.com/docs/en/sandboxing)).
- **srt on Linux** removes the network namespace entirely. The only way out is Unix domain sockets bind-mounted into the sandbox and bridged with `socat` to the host proxies. Pre-built seccomp BPF filters for x64 and arm64 block creating other Unix sockets. On Linux, mandatory deny paths only protect files that already exist ([srt README](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/README.md)).
- **Landlock** needs no privileges and can't be undone once applied. Network rules (`LANDLOCK_ACCESS_NET_BIND_TCP`, `LANDLOCK_ACCESS_NET_CONNECT_TCP`) arrived in ABI v4 (kernel 6.7). ABI v6 adds scoping for abstract Unix sockets and signals. UDP is still not covered ([kernel docs](https://docs.kernel.org/userspace-api/landlock.html)). Landlock matches TCP ports, not hostnames, so it still needs a proxy. It is attractive as an in-process, per-command rule set that needs no helper binary.

### 1.4 Anthropic sandbox-runtime (srt) — the reference local implementation

`npm i @anthropic-ai/sandbox-runtime`. CLI: `srt --settings cfg.json <cmd>`. Default settings file: `~/.srt-settings.json`. Config from the README:

```json
{
  "network": {
    "allowedDomains": ["github.com", "*.github.com"],
    "deniedDomains": ["malicious.com"],
    "allowUnixSockets": ["/var/run/docker.sock"],
    "allowLocalBinding": false,
    "deniedResolvedAddresses": ["10.0.0.0/8"],
    "tlsTerminate": { "excludeDomains": ["internal-mtls.example.net"], "extraCaCertPaths": ["/etc/internal-roots.pem"] }
  },
  "filesystem": {
    "denyRead": ["~/.ssh"], "allowRead": ["."],
    "allowWrite": [".", "src/", "/tmp"], "denyWrite": [".env", "secrets/"]
  },
  "ignoreViolations": { "*": ["/usr/bin", "/System"] },
  "enableWeakerNestedSandbox": false,
  "enableWeakerNetworkIsolation": false,
  "mandatoryDenySearchDepth": 3
}
```

Rule semantics:
- **Network:** deny unless allowed.
- **Read:** allow unless denied; `allowRead` can re-open a path inside a `denyRead`.
- **Write:** deny unless allowed; `denyWrite` beats `allowWrite`.
- **Always write-protected:** shell rc files, `.gitconfig`, `.git/hooks`, `.git/config`, `.vscode/`, `.idea/`, `.claude/commands|agents`, `.mcp.json`.

Library API:

```ts
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
await SandboxManager.initialize(config)                       // starts HTTP + SOCKS5 proxies
const wrapped = await SandboxManager.wrapWithSandbox(cmd, undefined, undefined, undefined,
                                                     { commandId: 'inv-123', commandText: cmd })
spawn(wrapped, { shell: true })
SandboxManager.annotateStderrWithSandboxFailures('inv-123', stderr)  // explain EPERMs to the model
await SandboxManager.reset()
```

Windows support is alpha. It runs commands as a separate `srt-sandbox` user and uses a WFP `ALE_AUTH_CONNECT` filter so the only allowed outbound connections are to the proxy port range.

**Claude Code layers credential handling on top** ([docs](https://code.claude.com/docs/en/sandboxing)):
- `sandbox.credentials.files|envVars` with `mode: "deny"` unsets the env var or blocks reads of the file.
- `mode: "mask"` gives the sandboxed process a per-session sentinel value. The TLS-terminating proxy swaps in the real secret only on requests to the listed `injectHosts`. File masking works on Linux; macOS blocks the file instead.
- `strictAllowlist` and `allowManagedDomainsOnly` stop users from adding domains.
- `allowUnsandboxedCommands: false` removes the escape hatch that retries a failed command unsandboxed.

```json
{ "sandbox": { "enabled": true,
  "network": { "tlsTerminate": {}, "allowedDomains": ["*.github.com", "registry.npmjs.org"] },
  "credentials": { "envVars": [
    { "name": "GH_TOKEN", "mode": "mask", "injectHosts": ["api.github.com"] },
    { "name": "NPM_TOKEN", "mode": "mask" } ] } } }
```

**Known weaknesses** (from the srt docs):
- **Domain fronting:** broad allowlist entries such as `github.com` can carry exfiltration.
- **`docker.sock`:** allowing it effectively grants host root.
- **Nested Docker:** `enableWeakerNestedSandbox` weakens isolation considerably.

### 1.5 Codex CLI

- Three sandbox modes: `read-only`, `workspace-write` (default) and `danger-full-access`.
- Approval policies: `on-request`, `never`, `granular`, and `auto_review`, which sends requests to a reviewer agent first ([Codex security](https://learn.chatgpt.com/docs/agent-approvals-security)).
- `.git`, `.codex` and `.agents` stay read-only.
- Network uses permission profiles backed by `codex-network-proxy`: HTTP on `127.0.0.1:3128`, SOCKS5 on `:8081`. The proxy has a **`mode = "limited"`** read-only network mode (it enables MITM automatically), DNS-rebinding protection (hostnames that resolve to private IPs stay blocked even if allowlisted), and scoped wildcards `*.x`/`**.x`. The global `*` wildcard is rejected ([README](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/README.md)).

```toml
default_permissions = "workspace"
[permissions.workspace.network]
enabled = true
mode = "full"            # or "limited"
allow_local_binding = false
[permissions.workspace.network.domains]
"api.openai.com" = "allow"
```

`codex sandbox seatbelt|landlock -- <cmd>` runs any command under the sandbox, which is useful for conformance testing.

### 1.6 Containers and VMs on developer machines

- **Docker / devcontainers:** shared kernel, fine for reproducibility, weak against a hostile agent. Mounting `docker.sock` is equivalent to host root.
- **Docker Sandboxes** (microVM, GA on macOS/Windows around January 2026): each agent (Claude Code, Codex, Copilot CLI, Gemini CLI, Kiro) runs in its own microVM with only the workspace mounted and a private Docker daemon inside. Docker wrote its own VMM rather than using Firecracker, to get cross-platform support ([Docker blog](https://www.docker.com/blog/docker-sandboxes-run-claude-code-and-other-coding-agents-unsupervised-but-safely/), [product](https://www.docker.com/products/docker-sandboxes/)).
- **Apple `container` 1.0** (June 2026, Apache-2.0, Swift): one lightweight VM per OCI container through Virtualization.framework, with no always-on VM and no idle memory cost. It needs Apple silicon and macOS 26 ([technical overview](https://github.com/apple/container/blob/main/docs/technical-overview.md), [WWDC26 "container machines"](https://developer.apple.com/videos/play/wwdc2026/389/)). Harbor already has an `apple_container` environment adapter ([tree](https://github.com/harbor-framework/harbor/tree/main/src/harbor/environments)). **This is the strongest isolation available on a Mac without Docker Desktop.**
- **gVisor / Kata / Firecracker** are Linux-server technologies. Firecracker needs KVM, so on a Mac it would only run inside a Linux VM with nested virtualization, which is not a practical local default.
- **Kubernetes `agent-sandbox`** (SIG Apps) provides a `Sandbox` CRD (singleton stateful pod with stable identity and pause/resume) and a `SandboxWarmPool` for pre-warmed allocation. It delegates isolation to a gVisor or Kata `RuntimeClass` ([repo](https://github.com/kubernetes-sigs/agent-sandbox), [docs](https://agent-sandbox.sigs.k8s.io/docs/)). It is the natural self-hosted backend for a fleet.

### 1.7 Egress-control patterns (compare before designing `NetworkPolicy`)

| Pattern | Enforced on | Hostname aware? | Non-HTTP | Credential injection | Used by |
|---|---|---|---|---|---|
| Local proxy + OS block of direct egress | CONNECT host / SOCKS target | yes | via SOCKS5 | yes if TLS terminated (MITM CA env vars: `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, …) | srt, Claude Code, Codex |
| SNI (443) / Host header (80) inspection at provider edge | provider network | yes, 80/443 only; other ports CIDR-only | CIDR | `network.rules` header injection (HTTPS) | E2B ([docs](https://docs.e2b.dev/docs/sandbox/internet-access)) |
| Domain allowlist + per-domain transforms/forwarding | provider edge | yes | CIDR subnets | `transform: [{headers}]`, `forwardURL`, request matchers | Vercel Sandbox ([SDK](https://vercel.com/docs/sandbox/sdk-reference)) |
| CIDR allowlist + TLS-only domain allowlist (beta) | provider | 443 only | CIDR | no | Modal `block_network`, `outbound_cidr_allowlist`, `outbound_domain_allowlist` ([docs](https://modal.com/docs/guide/sandbox-networking)) |
| Harbor task network mode | per environment adapter | depends on provider capability flags | — | — | `network_mode = public/no-network/allowlist`, `allowed_hosts` |

Design takeaways:
- Model **three separate concerns**: reachability, which is hosts, CIDRs and ports; request constraints, such as read-only methods; and secret materialization, which is sentinel plus inject.
- Make every policy **updatable at runtime**, so the network can be open during setup and closed during the agent phase. Harbor, E2B `updateNetwork()`, Vercel `update({networkPolicy})` and Modal all support this.
- Keep deny-by-default and DNS-rebinding protection mandatory.

### 1.8 Cloud sandboxes

#### 1.8.1 Provider notes (API shapes)

**E2B** runs Firecracker microVMs from templates ([docs](https://docs.e2b.dev/)).
- API: `Sandbox.create({ template, timeoutMs, envs, allowInternetAccess, network: { allowOut, denyOut, rules } })`, `sandbox.commands.run(cmd)`, `sandbox.files.read/write/list/watch`, `sandbox.pause()`, `Sandbox.connect(id)` to resume, `updateNetwork()`.
- Pause keeps filesystem and memory: about 4 s per GiB of RAM to pause, about 1 s to resume. Paused sandboxes are kept indefinitely until deleted (3p, [marktechpost](https://www.marktechpost.com/2026/08/27/best-agent-sandboxes-2026-cold-start-pricing-network-policy/)).
- There is a documentation MCP server at `docs.e2b.dev/mcp` and a desktop (computer-use) template.

**Daytona** offers container, VM and Windows sandbox classes.
- Snapshots: [docs](https://www.daytona.io/docs/en/snapshots/). The fork and snapshot endpoints (v0.165.0, April 2026) create copy-on-write forks of *running* sandboxes, with fork-tree visualization and recursive delete. They became stable in 0.202.0 (July 2026) ([changelog](https://www.daytona.io/changelog/sandbox-fork-and-snapshot-endpoints), [stable](https://www.daytona.io/changelog/stable-sandbox-fork-and-snapshot-creation)).
- Sandboxes persist by default and auto-stop after 15 or 60 minutes. Network control is `networkBlockAll` plus an allowlist of up to 20 domains and 10 CIDRs (3p).
- Median TTI is very fast (0.27 s), but in one Aug-2026 concurrency benchmark only 37% of concurrent attempts succeeded (3p).

**Modal Sandboxes** use gVisor ([guide](https://modal.com/docs/guide/sandboxes)).
- API: `modal.Sandbox.create(image=…, timeout=…, block_network=…, outbound_cidr_allowlist=…, encrypted_ports=…)`, `sb.exec(...)`, filesystem API ([files](https://modal.com/docs/guide/sandbox-files)), tunnels, `sb.create_connect_token()`.
- `sb.snapshot_filesystem()` returns an `Image` kept for 30 days by default, or indefinitely with `ttl=None`. Memory snapshots (`_experimental_snapshot()`) are early preview and expire after 7 days. You cannot snapshot while an `exec` is running, and background processes do not survive restore ([snapshots](https://modal.com/docs/guide/sandbox-snapshots)).
- Default timeout is 5 minutes, maximum 24 hours. Modal has the richest GPU catalog.

**Vercel Sandbox** runs Firecracker microVMs. It has the most complete SDK surface ([SDK ref](https://vercel.com/docs/sandbox/sdk-reference)):
- **Lifecycle:** `Sandbox.create({ source: {git|tarball|snapshot}, resources: {vcpus}, ports, timeout, networkPolicy, persistent, snapshotExpiration, keepLastSnapshots, mounts, env })`, `Sandbox.get({name, resume})`, `Sandbox.getOrCreate`, **`Sandbox.fork({sourceSandbox})`**.
- **Commands and files:** `runCommand({cmd,args,cwd,env,sudo,detached})` returns `Command`, with `.logs()` async-iterable, `.wait()` and `.kill()`. `sandbox.fs.*` mirrors `node:fs/promises`.
- **State:** `snapshot()`, `Snapshot.tree()` for ancestry, `stop()` (returns the auto-snapshot plus `activeCpuDurationMs` and network transfer), `update({networkPolicy,…})`, `extendTimeout()`. Beta persistent `Drive`s and multi-user `createUser/asUser` are also available.
- **Network:** `NetworkPolicy = "allow-all" | "deny-all" | { allow: string[] | {[domain]: [{transform:[{headers}], forwardURL, match}]}, subnets: {allow, deny} }`.

**Cloudflare Sandbox SDK** runs full Linux containers on Cloudflare Containers, driven from a Worker or Durable Object ([docs](https://developers.cloudflare.com/sandbox/)).
- API: `getSandbox(env.Sandbox, id)`, `exec`, `startProcess` (background), `writeFile/readFile/mkdir/watch`, `createCodeContext` + `runCode` (Jupyter-like rich output), `exposePort` (preview URLs), WebSocket `terminal`.
- **Backup/restore** (February 2026): `createBackup()` squashfs-compresses a directory to R2, and `restoreBackup()` mounts it as a FUSE overlayfs copy-on-write layer, so one backup can be forked across many sandboxes ([guide](https://developers.cloudflare.com/sandbox/guides/backup-restore)).
- Sandboxes sleep after about 10 minutes idle and the disk resets unless backed up. Billing is for active CPU. The measured cold start is the slowest of the group, about 5 s median (3p).

**Northflank** runs Kata Containers on Cloud Hypervisor, or gVisor where nested virtualization isn't available. It has the lowest allocated-resource pricing in the 3p comparison, and is also a BYOC/Kubernetes play ([blog](https://northflank.com/blog/how-to-sandbox-ai-agents)).

**Runloop Devboxes** support create, suspend, resume, snapshot and shutdown, sync or async exec, named shell sessions, tunnels and SSH keys. Suspend keeps **disk only**, so daemons must be restarted on resume ([suspend/resume](https://docs.runloop.ai/docs/tutorials/running-agents-on-sandboxes/suspend-resume-workflow)).

**Morph Cloud (Infinibranch)** is built on MorphVM with the MorphFS copy-on-write filesystem. Snapshots are immutable, instances boot from snapshots, and `snapshot, clones = instance.branch(count=3)` clones a running VM. Snapshot, branch and restore are claimed to take under 250 ms ([branch](https://cloud.morph.so/docs/documentation/instances/branch), [overview](https://cloud.morph.so/docs/documentation/overview)). It is the best fit for tree search, best-of-N, or MCTS over environment states.

**Fly.io Sprites** (January 2026) are persistent Firecracker VMs with 100 GB disks. They idle-stop billing and checkpoint/restore in about 1 s ("git commit for your whole system"). The whole lifecycle is also exposed as an MCP server (March 2026) ([Sprites](https://fly.io/sprites/), [checkpoint](https://fly.io/sprites/checkpoint-restore/), [Simon Willison](https://simonwillison.net/2026/Jan/9/sprites-dev/)).

**Claude Managed Agents environments** (beta header `managed-agents-2026-04-01`) define four objects: **Agent** (model, prompt, tools, MCP servers, skills), **Environment** (Anthropic cloud sandbox or `{"type":"self_hosted"}`), **Session**, and **Events** over SSE ([overview](https://platform.claude.com/docs/en/managed-agents/overview)). In self-hosted mode, *your* long-running `EnvironmentWorker` **polls a work queue over outbound HTTPS only**. It runs bash, read, write, edit, glob and grep plus custom tools in `/workspace`, syncs memory stores, and posts results back ([self-hosted](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes)). **This "outbound-poll worker" is a good pattern for putting an environment behind a firewall without inbound connections.**

#### 1.8.2 Comparison (verify numbers; (3p) = MarkTechPost Aug-2026 benchmark unless noted)

| Provider | Isolation | Median TTI (3p) | CPU / mem price (3p) | Persistence default | Memory snapshot | Fork | Network policy | Max session |
|---|---|---|---|---|---|---|---|---|
| E2B | Firecracker | 1.61 s | $0.0504/vCPU-h, $0.0162/GiB-h; Pro $150/mo | killed; `pause()` | yes (pause) | via snapshot | domains/IPs/CIDRs, `updateNetwork()` | 1 h Hobby / 24 h Pro |
| Daytona | container / VM / Windows | 0.27 s (37% success under concurrency) | same as E2B, no plan floor | persistent, auto-stop | VM class only | **live CoW fork (stable)** | block-all, 20 domains / 10 CIDRs | configurable |
| Modal | gVisor | 0.88 s | $0.071/vCPU-h, $0.024/GiB-h | terminated | experimental, 7-day TTL | via FS snapshot image | block, CIDR, TLS-domain (beta), runtime update (experimental) | 24 h |
| Vercel | Firecracker | 0.67 s | $0.128/active vCPU-h, $0.0212/GB-h | auto-snapshot on stop (30-day expiry) | no | **`Sandbox.fork`** | deny-all, domain + transforms, CIDR, live update | 45 min Hobby / 24 h Pro |
| Cloudflare | container | 5.06 s | $0.072/active vCPU-h, $0.009/GiB-h; $5/mo | sleeps at 10 min, disk resets | no | backup → CoW restore | internet on/off, glob allowlist | idle sleep |
| Runloop | microVM | 0.89 s | $0.108/CPU-h | suspend (disk) | no | snapshots | — | suspend/resume |
| Fly Sprites | Firecracker | seconds | $0.07/CPU-h, $0.044/GB-h (active) | persistent | checkpoint | via checkpoint | policies (SDK) | unlimited |
| Northflank | Kata / CH / gVisor | — | $0.0167/vCPU-h, $0.0083/GB-h | configurable | — | — | — | unlimited |
| Morph | MorphVM | <250 ms snapshot/branch (vendor) | — | pause/resume, TTL | yes | **`branch(count)`** | — | TTL |

#### 1.8.3 Existing normalization layers (prior art)

- **Harbor `BaseEnvironment`** ([source](https://github.com/harbor-framework/harbor/blob/main/src/harbor/environments/base.py)):
  - Abstract methods: `start(force_build)`, `stop(delete)`, `upload_file/dir`, `download_file/dir`, `exec(command, cwd, env, timeout_sec, user) -> ExecResult{stdout, stderr, return_code}`, `is_dir/is_file`, `set_network_policy`, `run_healthcheck`, per-service ops for compose.
  - **`EnvironmentCapabilities`** flags: `stream`, `gpus`, `tpus`, `disable_internet`, `network_allowlist`, `network_allowlist_hostnames|wildcard_hostnames|ipv4_addresses|ipv6_addresses|ipv4_cidrs|ipv6_cidrs`, `dynamic_network_policy`, `windows`, `mounted`, `docker_compose`.
  - Adapters: docker, podman, apple_container, kata, singularity, gke, openshift, ec2, skypilot, ssh, e2b, daytona, modal, runloop, vercel, beam, blaxel, tensorlake, novita, hf_sandbox, langsmith, hyperbrowser, cua_cloud, use_computer, and more.
- **OpenAI Agents SDK sandbox agents** (beta) ([quickstart](https://github.com/openai/openai-agents-python/blob/main/docs/sandbox_agents.md), [clients](https://github.com/openai/openai-agents-python/blob/main/docs/sandbox/clients.md)):
  - `SandboxAgent(default_manifest=Manifest(entries={"repo": LocalDir(...)}), capabilities=Capabilities.default() + [Skills(...)])`.
  - Run config: `RunConfig(sandbox=SandboxRunConfig(client=UnixLocalSandboxClient() | DockerSandboxClient(...), session=…, session_state=…, snapshot=…))`.
  - Capabilities: `Shell` (`exec_command`, `write_stdin` with PTY), `Filesystem` (apply_patch, view_image), `Skills`, `Memory`, `Compaction`.
  - Mount providers: S3, GCS, R2, Azure Blob, Box.
  - Key design line: *"The outer runtime still owns approvals, tracing, handoffs… The sandbox session owns commands, file changes, and environment isolation."*
  - `UnixLocalSandboxClient(inherit_host_environment=False)` scrubs the environment but gives **no isolation**.
- **Temporal + Agents SDK:** `temporal_sandbox_client("daytona")` sends each `session.exec/read/write` as a named activity (`daytona-sandbox_session_exec`), and serializes sandbox session state into workflow history ([README §Sandbox Support](https://github.com/temporalio/sdk-python/blob/main/temporalio/contrib/openai_agents/README.md)).
- **verifiers runtimes:** `subprocess` (debug only), `docker`, and remote `prime` / `modal` ([architecture](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/architecture.md)).

---

## 2. Browser and computer-use environments

### 2.1 Two observation/action styles

| | Accessibility-tree + refs | Screenshot + coordinates |
|---|---|---|
| Model requirement | text-only works | vision |
| Token cost | low (YAML/text tree) | high (images; cap history) |
| Robustness | stable refs until DOM/navigation changes; fails on canvas/WebGL | universal (desktop apps, canvas) |
| Examples | Playwright MCP `browser_snapshot` refs; Anthropic `read_page`/`find` `[ref_N]`; Stagehand `observe` | Anthropic computer toolset; OpenAI `computer`; Playwright MCP `--caps=vision` |

### 2.2 Concrete tool surfaces

- **Anthropic `browser_toolset_20260801`** (GA 2026-08-19, Claude API only) ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool)):
  - **31 member tools:** `navigate, screenshot, zoom`; pointer tools (`left_click … hover, scroll_to`); `type, key, hold_key, wait`; `read_page, find, get_page_text`; `form_input, file_upload*`; `read_console*, read_network*, javascript_exec*`; `new_tab, list_tabs, switch_tab, close_tab`. An asterisk means off by default.
  - Targets are `{"type":"ref","ref":"ref_3"}` or `{"type":"coordinate","x":…,"y":…}`. Refs belong to a tab and become stale after navigation.
  - **The client hosts the browser** (Playwright/Puppeteer/CDP), so nothing runs on Anthropic's side.
  - Results can include a `browser_state` block listing tabs.
- **Anthropic `computer_toolset_20260801`** (no beta header on current models; `computer_20251124` needs a beta header on older ones) ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)):
  - 17 members, including `zoom(region)`, clicks, drags, `scroll`, `key(repeat)` and `hold_key`.
  - Coordinates are in **screenshot pixel space**, limited to a 1568 px long edge and about 1.15 MP. The client scales coordinates back to the real screen.
  - When several actions come back in one turn, run them in order and **stop at the first failure**, marking the rest as not executed.
  - `display_width_px` is rejected in the new toolset.
  - Reference environment: Docker with Xvfb, Mutter and Tint2 ([quickstart](https://github.com/anthropics/claude-quickstarts/tree/main/computer-use-demo)).
- **OpenAI `computer` tool** (Responses API) ([guide](https://developers.openai.com/api/docs/guides/tools-computer-use)): a `computer_call{call_id, actions:[{type:"click",button,x,y},{type:"type",text},…]}` answered by `computer_call_output{output:{type:"computer_screenshot", image_url}}`. Action types are click, double_click, drag, move, scroll, keypress, type, wait and screenshot. Native computer use arrived with GPT-5.4 in March 2026 ([OpenAI](https://openai.com/index/introducing-gpt-5-4/)).
- **Playwright MCP** ([repo](https://github.com/microsoft/playwright-mcp), [docs](https://playwright.dev/mcp/introduction)): works with no vision model through accessibility snapshots, and `--caps=vision` adds coordinate tools. It supports Chromium, Firefox, WebKit and Edge, and includes tracing, video, network mocking and storage tools. Cloudflare Browser Run hosts it remotely ([CF](https://developers.cloudflare.com/browser-run/playwright/playwright-mcp/)).
- **Stagehand v3** (Browserbase) ([docs](https://docs.stagehand.dev/v3/references/stagehand)): `act()`, `extract()` (schema), `observe()` and `agent()`. It is CDP-native after dropping Playwright, with about 44% faster complex DOM interactions (vendor figure). Browserbase adds cloud browsers, persistent contexts, session replay, action caching and captcha solving.
- **browser-use** ([repo](https://github.com/browser-use/browser-use)): Python agent loop over CDP. "BU 2.0" shipped in January 2026. A hosted cloud API (v4) and AWS Bedrock AgentCore browsers are available as providers ([changelog](https://browser-use.com/changelog)). verifiers ships a CDP-driven `browser_use` harness ([harnesses](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/harnesses.md)).

**Design notes.**
- A `BrowserEnv` should run *inside* or *next to* an `Environment`, with a CDP endpoint so either a local Playwright or a remote Browserbase/Cloudflare browser can back it.
- Expose both snapshot-with-refs and screenshots.
- Keep a ref registry per tab that is invalidated on navigation.
- Put the browser behind the same `NetworkPolicy` as the rest of the environment.
- Screenshots and page text are the main prompt-injection channel. Tag them as untrusted in traces, and send consequential actions (form submits, purchases) to the approval broker.

---

## 3. Eval / RL environments as harness targets

### 3.1 From Gym to "container + verifier"

Classic `reset() → obs; step(action) → (obs, reward, done, info)` fits poorly when the *policy is a whole harness* (Claude Code, Codex, mini-swe-agent) that makes many tool calls inside a container. The 2025–2026 designs move the boundary:
- the **environment** is a provisioned runtime plus task files;
- the **agent/harness** runs until it stops;
- a **verifier** computes the reward afterwards, sometimes in a fresh box;
- the **trace** is the product.

Gym-style step APIs survive where the environment really is turn-based (games, τ-bench-style user simulation, OpenEnv).

### 3.2 Harbor and Terminal-Bench 2.0

Harbor (Laude Institute) came out alongside Terminal-Bench 2.0: `uv run harbor run --dataset terminal-bench@2.0 --agent oracle --n-concurrent 4` ([announcement](https://www.tbench.ai/news/announcement-2-0), [repo](https://github.com/harbor-framework/terminal-bench-2)). Task layout ([docs](https://www.harborframework.com/docs/tasks)):

```
instruction.md
task.toml          # schema_version, [task] name/version/authors, [agent] timeout_sec/user,
                   # [verifier] timeout_sec/environment_mode, [environment] cpus/memory_mb/storage_mb/
                   # gpus/gpu_types/os/docker_image/build_timeout_sec/env/network_mode/allowed_hosts
environment/Dockerfile
solution/solve.sh  # oracle
tests/test.sh      # must write /logs/verifier/reward.txt (scalar) or reward.json (named metrics)
```

- **Network modes:** `public` (default), `no-network`, `allowlist` with `allowed_hosts`. Each phase (agent, verifier) can override.
- **Verifier location:** shared by default (same container), or `environment_mode = "separate"`. In separate mode, declared artifacts and `/logs/artifacts/` are copied into a fresh verifier container at the same absolute paths.
- **Trajectories:** stored as **ATIF** (§6.3). Extensions include simulated-user RFCs ([rfcs](https://github.com/harbor-framework/harbor/tree/main/rfcs)).

### 3.3 Prime Intellect verifiers v1 and Environments Hub

The legacy v0 `MultiTurnEnv/ToolEnv` stack has been **removed**. v1 is built on ([overview](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/overview.md)):
- **Taskset:** loads `TaskData` rows (prompt, files, references, resources) with lifecycle hooks, tools, `@vf.metric` and `@vf.reward`.
- **Harness:** the program the model runs in, e.g. Claude Code, Codex, `bash`, `browser_use` or `null`.
- **Agent:** harness × model × runtime policy, producing a `Trace`.
- **Env:** control flow among agents. Examples: `SingleAgentEnv`, `IsolatedVerifierEnv`, `AgenticJudgeEnv` (shared or isolated), `UserSimEnv`, `BestOfNEnv` ([env](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/env.md)).
- **Toolset:** taskset tools installed into harnesses as MCP servers.
- **Trace:** message graph, rewards, metrics, per-call `ModelCall` records, plus tokens and logprobs for RL.

The key mechanism is the **interception server**. The harness never calls the provider directly. Its base URL points at a local or tunnelled proxy that speaks whatever API that harness expects (OpenAI Responses for Codex, Anthropic Messages for Claude Code). The proxy builds traces live, forces sampling parameters, and can rewrite tool or web-search responses to block reward hacking ([architecture](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/architecture.md)). A custom harness implements:

```python
class MyHarness(Harness[MyHarnessConfig]):
    APPENDS_SYSTEM_PROMPT = True; SUPPORTS_MCP = True; SUPPORTS_RESUME = True  # resume ~ ACP
    async def setup(self, runtime: Runtime) -> None: ...
    async def launch(self, ctx, trace, runtime, endpoint, secret, mcp_urls, data) -> ProgramResult:
        env = {"HARNESS_BASE_URL": endpoint, "HARNESS_API_KEY": secret, "HARNESS_BASE_MODEL": ctx.model}
        return await runtime.run_program(["<HARNESS_BINARY>", prompt], env)
```

Harbor tasksets load directly with `HarborTaskset`. Harbor network modes map to verifiers allowlists, and interception and MCP URLs are added to the allowlist automatically. Provider-hosted web search is translated to provider domains or disabled if it can't be expressed safely ([harbor.md](https://github.com/PrimeIntellect-ai/verifiers/blob/main/docs/v1/harbor.md)).

### 3.4 OpenEnv (Meta PyTorch + Hugging Face, now multi-org governed)

OpenEnv provides Gymnasium-style `reset()`, `step()` and `state()` with typed Pydantic `Action`/`Observation`/`State`/`StepResult`, served over HTTP from containers or HF Spaces. It supports MCP tool environments (`call_tool()` vs `step()`, and "simulation vs production mode"). Its technical committee includes Meta-PyTorch, Hugging Face, Modal, Prime Intellect, NVIDIA, Microsoft and others. It is still labelled experimental ([docs](https://huggingface.co/docs/openenv/index), [blog](https://huggingface.co/blog/openenv)). TRL integrates with it ([TRL](https://huggingface.co/docs/trl/openenv)).

### 3.5 Other benchmarks that shape the abstraction

- **SWE-bench family.**
  - *Verified* is effectively saturated: a co-creator said 93.9% ([HN](https://news.ycombinator.com/item?id=47912620)), and aggregators report about 96% in September 2026 (3p).
  - *SWE-bench Pro* is the harder successor.
  - **SWE-Gym** and **SWE-smith** (250+ environments, one Docker image per repo, 26k trajectories) generate training environments from GitHub repos ([SWE-smith](https://github.com/SWE-bench/SWE-smith)).
  - For the abstraction this means: image per repo, instance-specific setup, and a hidden-test verifier. A bash-only harness (mini-swe-agent) is the standard baseline.
- **τ-bench → τ²-bench → τ³-bench** (Sierra):
  - Tool-agent-*user* interaction with policy documents.
  - τ² adds **dual control**: the simulated user also acts on the shared environment (telecom).
  - τ³ adds multimodal, knowledge (banking) and full-duplex voice ([repo](https://github.com/sierra-research/tau2-bench)).
  - Takeaways: environments need a **UserSimulator** agent slot and a **state-hash reward** that compares the final DB state to the goal state.
- **OSWorld / OSWorld-Verified:** 369 desktop tasks in VM snapshots with execution-based evaluators. Several systems now beat the 72.36% human baseline ([leaderboard aggregator](https://benchlm.ai/benchmarks/osworld-verified), 3p). Takeaways: VM snapshot reset and screenshot/a11y observations are required.
- **NeMo Gym** (NVIDIA) standardizes rollouts as OpenAI Responses API items. HUD offers an environment/eval/RL platform ([HUD](https://www.hud.ai/resources/best-reinforcement-learning-tools)).

### 3.6 Synthesis: the canonical eval object model

```
Task      = { id, instruction, image|dockerfile, resources, timeouts, networkPolicy{agent,verifier},
              artifacts[], solution?, verifier{ mode: shared|separate, command, rewardPath } }
Trial     = Task × HarnessSpec × ModelSpec × EnvironmentProvider × seed
Episode   = Env.run(Task, Agents)  // single agent, solver+judge, user-sim, best-of-N
Result    = { rewards{}, metrics{}, trace(ATIF + OTel), environmentUsage, cost }
```

---

## 4. Protocols

### 4.1 Model Context Protocol (MCP)

**Revision timeline and what changed:**

| Revision | Key changes relevant to harnesses |
|---|---|
| **2025-06-18** | Structured tool output (`outputSchema` on tools, `structuredContent` in results). **Elicitation** (`elicitation/create` with a restricted JSON `requestedSchema`; `accept/decline/cancel`). **Resource links** in tool results (`type: "resource_link"`). MCP servers classified as OAuth 2.1 **resource servers** (RFC 9728 Protected Resource Metadata; clients must send RFC 8707 `resource`). JSON-RPC batching removed. `MCP-Protocol-Version` HTTP header. `title` fields. |
| **2025-11-25** ([changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog)) | OIDC discovery. Icons (SEP-973). Incremental scope consent via `WWW-Authenticate` (SEP-835). **URL-mode elicitation** (SEP-1036). **Tool calling inside sampling** (`tools`, `toolChoice`; SEP-1577). **Client ID Metadata Documents** (SEP-991). **Experimental tasks** (SEP-1686). Input-validation errors returned as tool errors so the model can self-correct (SEP-1303). SSE polling. JSON Schema 2020-12 as default dialect. |
| **2026-07-28** (latest) ([changelog](https://modelcontextprotocol.io/specification/latest/changelog)) | **Stateless:** no `initialize`, no `Mcp-Session-Id`; every request carries `_meta["io.modelcontextprotocol/protocolVersion"|"clientCapabilities"|"clientInfo"]`. **`server/discover`** (required). **`subscriptions/listen`** replaces GET streams and `resources/subscribe`. `ping` and `logging/setLevel` removed (log level set per request in `_meta`). **MRTR** replaces server-initiated requests. Every result has `resultType`. SSE resumability (`Last-Event-ID`) removed. Tasks moved to an **extension**. `CacheableResult` (`ttlMs`, `cacheScope`). Deterministic `tools/list` order (helps prompt caching). `Mcp-Method`/`Mcp-Name` headers and `x-mcp-header`. Full JSON Schema 2020-12 for input/output schemas. OTel `traceparent`/`tracestate`/`baggage` in `_meta` (SEP-414). **Deprecated:** Sampling, Roots, Logging (SEP-2577), HTTP+SSE transport, DCR in favor of CIMD. 12-month deprecation window. |

**Multi Round-Trip Requests** ([MRTR](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr)): `tools/call`, `resources/read` and `prompts/get` may return

```json
{ "resultType": "input_required",
  "inputRequests": { "github_login": { "method": "elicitation/create",
      "params": { "mode": "form", "message": "Please provide your GitHub username",
                  "requestedSchema": { "type": "object", "properties": { "name": { "type": "string" } } } } } },
  "requestState": "AEAD-protected blob" }
```

The client gathers the input, then **retries with a new JSON-RPC id**, sending `inputResponses` keyed by the same names and echoing `requestState` unchanged. The server must integrity-protect `requestState` and should bind it to the principal, a TTL and the request digest. This fits durable harnesses unusually well. An elicitation becomes a journaled "wait for human", after which the retry is a normal step, and no live connection has to survive the wait.

**Tasks extension** ([overview](https://modelcontextprotocol.io/extensions/tasks/overview), [ext-tasks](https://github.com/modelcontextprotocol/ext-tasks)):
- The client opts in with `extensions: {"io.modelcontextprotocol/tasks": {}}` in its per-request capabilities.
- The server may return `resultType: "task"` with `taskId`, `status`, `ttlMs` and `pollIntervalMs`.
- Statuses are `working | input_required | completed | failed | cancelled`.
- Methods: `tasks/get` (includes `inputRequests` when `input_required`, `result`/`error` when terminal), `tasks/update` (`inputResponses`), `tasks/cancel` (cooperative), optional `notifications/tasks` via `subscriptions/listen`.
- **Clients should persist task IDs**, so these map directly onto journal entries.

**Other extensions:**
- **MCP Apps** (`io.modelcontextprotocol/ui`, spec 2026-01-26): tools declare `_meta.ui.resourceUri: "ui://…"`. The host fetches HTML with mime `text/html;profile=mcp-app` and renders it in a sandboxed iframe with CSP and permissions from `_meta.ui`. The app talks to the host over JSON-RPC via postMessage (`ui/initialize`, `tools/call`, …). Supported by Claude, Claude Desktop, VS Code Copilot, M365 Copilot, Goose, Postman and MCPJam ([apps](https://modelcontextprotocol.io/extensions/apps/overview)).
- **Skills over MCP** (`io.modelcontextprotocol/skills`): `skills/list` and `skills/get` return frontmatter plus a manifest of URI, sha256 digest and size. Files are read through `resources/read` on `skill://name/SKILL.md`. Hosts must verify digests, bind approval to the manifest, and never pre-fetch. Limits are 512 files or 16 MiB per skill ([skills](https://modelcontextprotocol.io/extensions/skills/overview)).
- **Auth extensions:** OAuth client credentials (machine-to-machine) and enterprise-managed authorization.

**Harness implications:**
1. Build the MCP client behind a `McpConnection` abstraction that negotiates the revision: 2026-07-28 `server/discover`, or fall back to `initialize`.
2. Surface structured results (`structuredContent`) to the model *and* the trace.
3. Treat elicitation, MRTR and task `input_required` as one approval/input event type.
4. Don't build new features on sampling. Expose `ModelGateway` directly instead.
5. Propagate W3C trace context in `_meta` so MCP server spans join the harness trace.
6. Stdio servers are processes and should run inside the same `Environment`/sandbox policy as bash.

### 4.2 A2A (Agent2Agent) 1.0

Per the spec site, A2A is maintained under the Agentic AI Foundation, and the normative definition is `spec/a2a.proto` ([spec](https://a2a-protocol.org/latest/specification/)).
- **Bindings:** JSON-RPC 2.0/HTTP, gRPC, HTTP+JSON/REST.
- **Discovery:** an **Agent Card** at a well-known URL (identity, skills, endpoints, auth schemes, optional signatures), plus an extended card after authentication.
- **Objects:** `Task{id, contextId, status{state,timestamp}, artifacts, history}`, `Message{messageId, role: ROLE_USER|ROLE_AGENT, parts}`, `Part` (text/file/data), `Artifact`.
- **States:** `TASK_STATE_SUBMITTED → WORKING →` terminal `COMPLETED | FAILED | CANCELED | REJECTED`; interrupted `INPUT_REQUIRED | AUTH_REQUIRED`.
- **Operations:** `SendMessage`, `SendStreamingMessage`, `GetTask`, `ListTasks`, `CancelTask`, `SubscribeToTask`, push-notification config (webhooks), `GetExtendedAgentCard`.
- **Versioning:** clients send the `A2A-Version` header. v1.0 removed the `kind` discriminator (breaking change from 0.3).
- **Harness role:** expose a harness-built agent as a remote peer, or call remote agents as tools. A2A tasks and MCP tasks are close cousins, so one internal `LongRunningHandle` type can back both.

### 4.3 AG-UI (Agent–User Interaction)

Event protocol from agent backend to frontend over SSE or a binary transport ([events](https://docs.ag-ui.com/concepts/events)):
- **Input:** `RunAgentInput{threadId, runId, state, messages, tools, context, forwardedProps, resume[]}`. `resume` addresses open interrupts.
- **Lifecycle:** `RUN_STARTED/RUN_FINISHED(outcome)/RUN_ERROR`, `STEP_STARTED/FINISHED`.
- **Text and tool calls:** `TEXT_MESSAGE_START/CONTENT/END/CHUNK`, `TOOL_CALL_START/ARGS/END/RESULT/CHUNK`.
- **State:** `STATE_SNAPSHOT`, `STATE_DELTA` (RFC 6902 JSON Patch), `MESSAGES_SNAPSHOT`.
- **Reasoning:** `REASONING_*`, including `REASONING_ENCRYPTED_VALUE`.
- **Activity and subagents:** `ACTIVITY_SNAPSHOT/DELTA`, `SUBAGENT_STARTED/FINISHED/ERROR`.
- **Extension points:** `RAW`, `CUSTOM`.
- **Base fields:** `type`, `timestamp`, `rawEvent`, `metadata` (last write wins, e.g. token usage), `subagentRunId`.

**Harness role:** the internal event bus should be a superset that projects losslessly onto AG-UI, ACP `session/update` and OTel spans.

### 4.4 ACP (Agent Client Protocol, Zed)

ACP is an LSP-like JSON-RPC 2.0 protocol between editor (client) and agent, over stdio today; remote HTTP/WebSocket is work in progress ([intro](https://agentclientprotocol.com/overview/introduction), [protocol](https://agentclientprotocol.com/protocol/overview)).
- **Agent methods:** `initialize`, `authenticate`, `session/new` (takes `cwd` and `mcpServers`), `session/load`, `session/prompt`, `session/set_mode`, `logout`; notification `session/cancel`.
- **Client methods:** `session/request_permission`, `fs/read_text_file`, `fs/write_text_file`, `terminal/create|output|wait_for_exit|kill|release`, `elicitation/create`.
- **Notification `session/update`:** message and thought chunks, tool calls and updates, plans, available-command updates, mode changes.
- **Conventions:** absolute paths, 1-based lines, camelCase properties, snake_case discriminators.
- **Harness implications:**
  - ACP defines a *client-provided environment*: the editor supplies fs and terminal. A toolkit `Environment` adapter backed by the ACP client lets the same harness run inside Zed or JetBrains with the editor's buffers and terminals.
  - A harness exposed *as* an ACP agent gains every ACP editor as a UI.
  - verifiers uses ACP-style resume for user simulation (`SUPPORTS_RESUME`).

### 4.5 OpenAI Responses API and Agents SDK conventions

- **Responses API** ([conversation state](https://developers.openai.com/api/docs/guides/conversation-state)):
  - Output is a typed item list: `message`, `reasoning` (encrypted by default; replay items verbatim, including `phase`), `function_call`/`function_call_output`, `computer_call`, hosted tool calls, MCP items.
  - Threading uses `previous_response_id` or a durable `conversation` object. `store` keeps responses for 30 days by default.
  - Server-side compaction uses `context_management`/`compact_threshold`, or standalone `/responses/compact`.
  - Background mode and WebSocket mode keep the same continuation semantics.
- **Agents SDK** ([docs](https://openai.github.io/openai-agents-python/)):
  - Core: `Agent`, `Runner`, function/hosted/MCP tools, handoffs, guardrails.
  - **Sessions:** `SQLiteSession`, `SQLAlchemySession`, `RedisSession`, `MongoDBSession`, `DaprSession`, `EncryptedSession`.
  - HITL interruptions with serializable `RunState`, plus realtime and voice.
  - **Sandbox agents** (§1.8.3).
  - **Tracing** ([tracing](https://openai.github.io/openai-agents-python/tracing/)): `trace_id` = `trace_<32>`, `group_id`, `workflow_name`. Span kinds: `agent_span`, `generation_span`, `function_span`, `guardrail_span`, `handoff_span`, `transcription/speech_span`, `task_span`, `turn_span`, `custom_span`. `TracingProcessor` has `on_trace_start/end` and `on_span_start/end`, registered with `add_trace_processor` or `set_trace_processors`.
- **Anthropic equivalents:** Managed Agents (`agents`, `environments`, `sessions`, events over SSE) and the Messages API toolsets (`*_toolset_20260801` members addressed by `toolset_name`).

### 4.6 Agent Skills standard and AGENTS.md

- **Agent Skills** ([spec](https://agentskills.io/specification)):
  - Layout: `skill-name/SKILL.md` plus optional `scripts/`, `references/`, `assets/`.
  - Frontmatter: `name` (1–64 chars, lowercase/digits/hyphens, must match the directory), `description` (≤1024 chars, what it does *and* when to use it), optional `license`, `compatibility` (≤500 chars), `metadata` (string map), `allowed-tools` (experimental; e.g. `Bash(git:*) Read`).
  - Progressive disclosure: about 100 tokens of metadata at startup, <5000-token body on activation, resources on demand. Keep `SKILL.md` under 500 lines and references one level deep.
  - Validate with `skills-ref validate`.
  - Distribution: filesystem, OpenAI Agents SDK `Skills` capability (lazy copy into `.agents/`), Managed Agents (downloaded to `/workspace/skills/`), MCP skills extension.
- **AGENTS.md** ([agents.md](https://agents.md/)): plain Markdown with no required fields, stewarded by the Agentic AI Foundation under the Linux Foundation. The nearest file to the edited code wins, and user prompts override. Used by more than 60k repos and 20+ tools. Harness loader rule: walk from cwd up to the repo root, concatenate from nearest to farthest or apply nearest-wins, and treat `CLAUDE.md` and similar files as aliases. Codex keeps `.agents/` write-protected.

### 4.7 Who talks to whom

| Edge | Protocol | Transport | Long-running/HITL primitive |
|---|---|---|---|
| Harness ↔ tools/data | MCP | stdio, Streamable HTTP | MRTR `input_required`; Tasks extension |
| Harness ↔ UI (web) | AG-UI | SSE / binary | interrupts + `resume[]` |
| Harness ↔ editor | ACP | JSON-RPC stdio | `session/request_permission`, `elicitation/create` |
| Harness ↔ other agents | A2A | JSON-RPC / gRPC / REST | `INPUT_REQUIRED`, push notifications |
| Harness ↔ model | Messages / Responses / Chat | HTTPS/WS | background responses |
| Harness ↔ knowledge packages | Agent Skills, AGENTS.md | files / MCP resources | — |

---

## 5. Durable execution for agents

### 5.1 The problem

An agent run is a long loop of expensive, **nondeterministic** LLM calls and **side-effecting** tools, with waits for humans that may last days. Durable execution systems keep a journal (event history or checkpoints) so a crashed worker resumes without re-calling the model or repeating side effects. For every system, the rules are the same:

1. Put every LLM call inside a step or activity, so its *output* is recorded and replay returns the stored value.
2. Put every tool with side effects inside a step with an **idempotency key**.
3. The orchestration code (the loop) must be deterministic. Use the journal's clock, random and UUID.
4. HITL is a durable promise, signal or event, not a blocked thread.
5. Long sleeps are durable timers.
6. Histories grow, so use continue-as-new or compaction, and keep large payloads out of the journal (claim-check pattern).
7. **Token streaming is not journaled.** Stream through a side channel and journal only the final message.

### 5.2 Systems

**Temporal** ([AI cookbook](https://docs.temporal.io/ai-cookbook)).
- Workflows (deterministic, replayed) and Activities (I/O, retried).
- **OpenAI Agents SDK integration:** `OpenAIAgentsPlugin(model_params=ModelActivityParameters(start_to_close_timeout=…))` automatically sends model calls through activities, and `activity_as_tool()` turns activities into agent tools ([README](https://github.com/temporalio/sdk-python/blob/main/temporalio/contrib/openai_agents/README.md)).
- Sandbox operations become activities too (pre-release).
- HITL via Signals/Updates, durable timers, Continue-As-New for long histories, claim check for large payloads.
- Integrations with Vercel AI SDK, Google ADK, LiteLLM, Strands and MCP.
- Tradeoffs: strongest guarantees and multi-language, but you run a cluster (or Temporal Cloud), need code versioning discipline, and there are history size limits.

**Restate** ([AI docs](https://docs.restate.dev/ai)).
- A single-binary server with a durable journal. `ctx.run(name, fn)` wraps LLM and tool calls, `ctx.sleep` gives durable timers, and **awakeables** (durable promises) handle approvals.
- **Virtual Objects** give keyed session state with single-writer concurrency, which fits "one agent session = one object".
- Integrations with Vercel AI SDK (middleware), OpenAI Agents SDK, Google ADK and Pydantic AI. Supports step inspection, trace export, and cancel/kill of stuck agents.
- Tradeoffs: lighter to operate than Temporal; the push-based invocation model fits serverless.

**DBOS** ([workflow tutorial](https://docs.dbos.dev/python/tutorials/workflow-tutorial)).
- A library, with no separate orchestration server. State lives in Postgres or SQLite.
- `@DBOS.workflow()` and `@DBOS.step()` with a determinism requirement. Workflow IDs act as idempotency keys (`SetWorkflowID`). `DBOS.sleep` is durable for days or weeks, and `SetWorkflowTimeout` cancels children too.
- Guarantees: workflows complete, steps run at least once but never re-run after completion, transactions commit exactly once.
- Also has queues, `send/recv`, events, and forking a workflow from a step (useful for "retry from step N with a different model").
- **Good fit for an embedded local toolkit: SQLite plus a library.**

**Inngest / AgentKit** ([step.ai](https://www.inngest.com/docs/features/inngest-functions/steps-workflows/step-ai-orchestration)).
- Event-driven functions with memoized steps (`step.run`, `step.sleep`, `step.waitForEvent`, `step.invoke`).
- **`step.ai.infer()`** offloads the provider request to Inngest, so the function is not running (or billed) while inference is in flight. `step.ai.wrap()` turns SDK calls into steps.
- AgentKit: `createAgent`, `createNetwork` with routers and shared state.
- Tradeoffs: hosted control plane; excellent for serverless and webhook-driven HITL.

**Cloudflare Workflows + Agents SDK** ([Agents API](https://developers.cloudflare.com/agents/api-reference/agents-api/)).
- Each `Agent` is a Durable Object: `this.state/setState` (synced to clients), embedded SQLite `this.sql`, `schedule()`/`scheduleEvery()`, `@callable()` RPC, `AIChatAgent` with resumable streaming, and `McpAgent` for MCP servers.
- **Fibers** (`runFiber`, `keepAlive`, `keepAliveWhile`) keep long runs alive across disconnects. `runWorkflow()` and `waitForApproval()` hand off to Workflows.
- Workflows (`step.do(name, cfg, fn)`, `step.sleep`, `step.waitForEvent`) handle multi-day durability. They pair naturally with the Cloudflare Sandbox SDK.
- Tradeoffs: proprietary runtime, but extremely cheap idle agents (hibernation).

**Vercel Workflow DevKit** ([workflows & steps](https://workflow-sdk.dev/docs/foundations/workflows-and-steps), [AI](https://workflow-sdk.dev/docs/ai)).
- Directives: `"use workflow"` (sandboxed, deterministic; `Math.random`/`Date` are fixed during replay) and `"use step"` (full Node access, results persisted, 3 retries by default, arguments passed by value).
- `sleep()` suspends with no compute. Webhooks and hooks provide resume points.
- Pluggable "worlds": local, Vercel, community Postgres.
- The AI integration's `WorkflowAgent` (earlier `DurableAgent` in `@workflow/ai`) runs `agent.stream({messages, writable: getWritable()})` with tools marked `"use step"`, and clients reconnect via `run.readable`.
- Tradeoffs: very ergonomic TypeScript (compiler transform); lock-in is modest because worlds can be swapped.

**LangGraph** ([durable execution](https://docs.langchain.com/oss/python/langgraph/durable-execution)).
- Checkpointers (`InMemorySaver`, `SqliteSaver`, `PostgresSaver`) save graph state per super-step under `thread_id`.
- Durability modes: `"exit"`, `"async"`, `"sync"`.
- HITL: `interrupt(value)` inside a node, resumed with `Command(resume=…)`. Wrap nondeterministic work in `@task` so it is not re-executed.
- **Gotcha:** a resumed node re-runs from its start. Any side effects before `interrupt()` must be idempotent or moved into tasks.
- Stores hold cross-thread memory. This is checkpoint-based, not replay: simpler to reason about, with coarser granularity.

**Pydantic AI** ships durable wrappers (`TemporalAgent`, `DBOSAgent`, `PrefectAgent`). This is evidence that "wrap an agent's model and tool calls as steps" is a reusable adapter shape.

### 5.3 Comparison

| | Model | LLM nondeterminism | HITL primitive | Long sleep | Streaming | Infra | Languages |
|---|---|---|---|---|---|---|---|
| Temporal | event-history replay | model call = Activity (auto in Agents SDK plugin) | Signal / Update | durable timer | side channel | server/cluster or Cloud | Go, Java, TS, Py, .NET, Ruby, PHP |
| Restate | journal replay | `ctx.run` | awakeable / durable promise | `ctx.sleep` | side channel | single binary / Cloud | TS, Java/Kotlin, Py, Go, Rust |
| DBOS | DB-checkpointed steps | `@DBOS.step` | `recv` / events | `DBOS.sleep` | side channel | Postgres/SQLite, library | Py, TS, Go, Java |
| Inngest | memoized re-invocation | `step.ai.infer` (offloaded) / `step.ai.wrap` | `step.waitForEvent` | `step.sleep` | realtime channel | hosted / self-host | TS, Py, Go |
| CF Workflows + Agents | step memoization + DO state | `step.do` | `waitForEvent` / `waitForApproval` | `step.sleep` | DO WebSockets, resumable | Cloudflare | TS |
| Vercel Workflow | event-log replay | `"use step"` | hooks / webhooks | `sleep()` | `getWritable()` durable stream | worlds | TS |
| LangGraph | per-step checkpoint | `@task` | `interrupt` / `Command(resume)` | external scheduler | `stream_mode` | checkpointer DB | Py, JS |

### 5.4 Agent-specific durability hazards (design for these)

- **Sandbox state is outside the journal.** Record `EnvironmentHandle{provider, id}` and, at each safe point, a `SnapshotRef`. On recovery: reattach if the environment is alive, otherwise restore the last snapshot and **replay journaled environment ops since that snapshot** (only if they are idempotent), or fail the step. Temporal's sandbox integration serializes session state into history for exactly this reason.
- **Exec is not idempotent.** `npm install` twice is usually fine; `git push` or `curl -X POST` twice is not. Classify tools as `pure | idempotent | effectful` and require an idempotency key, or a human override, when re-executing effectful ones after an ambiguous failure (activity timed out without an ack).
- **Prompt caches and model versions drift.** Journal the exact model ID and request hash. On replay, never re-call. On fork ("retry from step N with a different model"), start a new branch with its own journal and trace link (DBOS-style fork or Morph/Daytona environment fork).
- **Reasoning items are opaque** (encrypted reasoning, thinking signatures). Journal them verbatim, because the next turn must send them back.
- **HITL can take days.** MCP MRTR, MCP Tasks and A2A `INPUT_REQUIRED` all persist a request token. Journal `{requestState, inputRequests}` so the retry happens after resume, with no open connection.
- **History size.** Put big tool outputs (screenshots, logs) in blob storage and journal references. Compact the conversation at checkpoints with continue-as-new.

---

## 6. Observability

### 6.1 OpenTelemetry GenAI semantic conventions

These conventions now live in [open-telemetry/semantic-conventions-genai](https://github.com/open-telemetry/semantic-conventions-genai), and the old opentelemetry.io pages say they have moved. **Everything is still Development status.** Instrumentations traditionally gate the latest experimental conventions behind `OTEL_SEMCONV_STABILITY_OPT_IN=gen_ai_latest_experimental`, and message content behind an explicit opt-in such as `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`.

**`gen_ai.operation.name` well-known values:** `chat`, `generate_content`, `text_completion`, `embeddings`, `retrieval`, `execute_tool`, `create_agent`, `invoke_agent`, `invoke_workflow`, `plan`, `fetch_response`, `create_memory`, `search_memory`, `update_memory`, `upsert_memory`, `delete_memory`, `create_memory_store`, `delete_memory_store` ([agent spans](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md)).

| Span | Name | Kind | Key attributes |
|---|---|---|---|
| Inference | `{gen_ai.operation.name} {gen_ai.request.model}` (e.g. `chat claude-opus-5`) | CLIENT (INTERNAL for in-process) | `gen_ai.provider.name` (`anthropic`, `openai`, `aws.bedrock`, `gcp.vertex_ai`, …), `gen_ai.request.model/max_tokens/temperature/seed/…`, `gen_ai.response.id/model/finish_reasons/time_to_first_chunk`, `gen_ai.usage.input_tokens/output_tokens/cache_read.input_tokens/cache_write.input_tokens/reasoning.output_tokens` (+ text/image/audio breakdowns), `gen_ai.conversation.id`, `gen_ai.output.type`, opt-in `gen_ai.system_instructions/input.messages/output.messages/tool.definitions` |
| Create agent | `create_agent {gen_ai.agent.name}` | CLIENT | `gen_ai.agent.id/name/description/version` |
| Invoke agent | `invoke_agent {gen_ai.agent.name}` | CLIENT (remote) / INTERNAL (in-process) | agent attrs, `gen_ai.conversation.id`, `gen_ai.data_source.id`, request params |
| Invoke workflow | `invoke_workflow {gen_ai.workflow.name}` | INTERNAL | only for user-facing multi-agent/graph entry points; not for internal sub-runners |
| Plan | `plan {gen_ai.agent.name}` | INTERNAL | planning/decomposition phase |
| Execute tool | `execute_tool {gen_ai.tool.name}` | INTERNAL | `gen_ai.tool.name/description/type/call.id`, opt-in `gen_ai.tool.call.arguments/result` |

**Content capture guidance** ([spans](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-spans.md)):
- Default is off.
- Option 2 records JSON-schema'd messages on attributes; they are serialized to JSON strings where the language's spans can't hold structured attributes.
- Option 3 (recommended for production) uploads content to external storage through an in-process hook, called regardless of sampling, and records references on the span.

**Metrics:** `gen_ai.client.token.usage`, `gen_ai.client.operation.duration`.

**MCP conventions** ([mcp.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/mcp.md)):
- Span name `{mcp.method.name} {target}` (e.g. `tools/call get_weather`) on both client and server.
- Attributes: `mcp.method.name`, `mcp.protocol.version`, `mcp.session.id`, `mcp.resource.uri`, `mcp.request.id`.
- Metrics: `mcp.client|server.operation.duration`, `mcp.client|server.session.duration`.
- Context propagates through `_meta`, which the 2026-07-28 spec formalizes.

**Harness additions (no convention exists yet; use a `harness.*` namespace):**
- environment operations: `harness.env.exec`, `harness.env.snapshot`, `harness.env.fork`, with provider, isolation, exit code and durations
- sandbox violations: `harness.sandbox.violation` events with path, operation and command ID
- approvals: `harness.approval.requested/decided`
- journal replays: `harness.journal.replayed=true` on spans reconstructed from history, so they aren't double-counted
- compaction events

### 6.2 Backends

| Backend | Ingest | Data model | Notes |
|---|---|---|---|
| **Langfuse** ([OTel](https://langfuse.com/integrations/native/opentelemetry)) | OTLP HTTP (json/protobuf, **no gRPC**) at `/api/public/otel` (`/v1/traces`); Basic auth `pk:sk` + `x-langfuse-ingestion-version=4` | trace → observations of type `span, generation, event, embedding, agent, tool, chain, retriever, guardrail, evaluator` | maps `langfuse.*` > `gen_ai.*` > OpenInference `llm.*` > `mlflow.*`; `langfuse.session.id`, `langfuse.user.id`, `langfuse.observation.usage_details/cost_details`; open source/self-host |
| **Arize Phoenix / OpenInference** ([spec](https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md)) | OTLP | `openinference.span.kind` ∈ LLM, EMBEDDING, CHAIN, RETRIEVER, RERANKER, TOOL, AGENT, GUARDRAIL, EVALUATOR, PROMPT | flattened `llm.input_messages.N.message.*`, `llm.token_count.prompt/completion/total` (+cache), **`llm.cost.prompt/completion/total`**, `session.id`, `input.value/output.value` |
| **Braintrust** ([traces](https://www.braintrust.dev/docs/guides/traces)) | SDK wrappers (`wrapOpenAI`, `wrapAnthropic`), `traced()`, OTel | span types `eval, task, llm, function, tool, score, classifier`; fields input/output/expected/scores/metadata/metrics | experiments vs logs; online scoring; strong eval UX |
| **LangSmith** ([docs](https://docs.langchain.com/langsmith)) | SDK + OTel | run tree with `run_type` (llm, chain, tool, retriever, …) | tight with LangGraph; datasets/evals |
| **Logfire** ([docs](https://logfire.pydantic.dev/docs/)) | native OTel | generic OTel + GenAI conventions; SQL over spans | pairs with Pydantic AI; good for "whole-app" traces |
| OpenAI Agents SDK traces | `TracingProcessor` | trace/span with typed `span_data` | 25+ exporters; map `generation_span` → inference, `function_span` → execute_tool |

**Recommendation:** make OTel GenAI the canonical emitter and add backend-specific attributes (`langfuse.observation.type`, `openinference.span.kind`) through a small "dialect" mapper. Never make a backend SDK the primary API.

### 6.3 Trajectory formats

Spans suit latency and debugging. Training and replay need an ordered, lossless transcript.
- **ATIF v1.8** (Harbor) ([docs](https://www.harborframework.com/docs/agents/trajectory-format), [RFC](https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md)):
  - top level: `schema_version: "ATIF-v1.8"`, `session_id`, `agent{name, version, model_name}`, `steps[]`, `final_metrics`
  - each step: `step_id` (1-based), `timestamp`, `source: user|agent|system`, `message`, `reasoning_content`, `tool_calls[{tool_call_id, function_name, arguments}]`, `observation{results[{source_call_id, content}]}`, `metrics{prompt_tokens, completion_tokens, cached_tokens, cost_usd, logprobs?, completion_token_ids?}`
  - supports multimodal and audio
- **verifiers `Trace`:** message graph (branching, not just linear), rewards, metrics, errors, per-call `ModelCall{model, sampling, finish_reason, usage, timing, error}`, tokens and logprobs built with renderers.
- **Provider-native:** Responses API item lists (NeMo Gym uses these as the trajectory format), Anthropic message and content-block lists, and Claude Code / Codex session JSONL.
- **Toolkit recommendation:** store the **provider-native request/response pairs** as the source of truth. They are lossless, including encrypted reasoning and cache markers. Derive ATIF, OTel and AG-UI replays from them. Keep token IDs and logprobs when the gateway can get them.

### 6.4 Cost tracking

- Model cost is computed from `usage` fields. Keep cache read/write separate, because cache writes cost more and reads cost less; also keep reasoning tokens and per-modality counts. Price tables must be versioned by date and model ID. Compute cost at the gateway, write it to `gen_ai.usage.*`, and add `llm.cost.*` / `langfuse.observation.cost_details` for backends.
- Environment cost is billed per second of wall-clock or active CPU. Some providers report usage directly: Vercel `stop()` returns `activeCpuDurationMs` and `networkTransfer`, and sandbox objects expose `totalActiveCpuDurationMs`. Otherwise estimate as `(vCPU × rate + GiB × rate) × seconds`. Idle-heavy agents change the provider ranking: the 3p comparison shows 10-minute idle-heavy sessions costing 2–3× more on wall-clock billers (E2B, Daytona, Modal) than on active-CPU billers (Cloudflare, Vercel).
- Report a per-trial `CostReport{model_usd, env_usd, browser_usd, by_step[]}` in the trace root and in ATIF `final_metrics`.

---

## 7. Design implications for a componentized harness toolkit

### 7.1 Layering

```
┌──────────── Surfaces (adapters) ─────────────────────────────────────────────┐
│ CLI/TUI · ACP agent server · AG-UI SSE endpoint · A2A server · MCP server    │
└───────────────────────────────▲──────────────────────────────────────────────┘
                     AgentEvent bus (superset of AG-UI/ACP/OTel)
┌───────────────────────────────┴──────────────────────────────────────────────┐
│ Harness core: loop · context/compaction · tool router · ApprovalBroker       │
│   ↕ ModelGateway (providers + interception + cost)   ↕ Journal (durability)  │
│   ↕ ToolHosts: native tools · MCP clients (multi-revision) · Skills loader   │
└───────────────────────────────┬──────────────────────────────────────────────┘
          Environment port  (+ BrowserEnv/ComputerEnv, NetworkPolicy, FsPolicy)
┌───────────────────────────────┴──────────────────────────────────────────────┐
│ Providers: none · seatbelt(srt) · bwrap(srt) · landlock · docker · apple-    │
│ container · docker-sandbox · k8s-agent-sandbox · e2b · daytona · modal ·     │
│ vercel · cloudflare · runloop · morph · sprites · managed-agents-worker ·    │
│ acp-client(editor fs/terminal) · harbor-adapter                              │
└──────────────────────────────────────────────────────────────────────────────┘
      Tracer (OTel GenAI + harness.*) → exporters · TrajectoryStore (native → ATIF)
```

### 7.2 Environment port

```ts
export type Isolation = "none" | "process-policy" | "namespace" | "user-kernel" | "microvm" | "vm" | "remote";

export interface EnvironmentCapabilities {
  isolation: Isolation;
  os: Array<"linux" | "macos" | "windows">;
  exec: { pty: boolean; background: boolean; stdin: boolean; users: boolean };
  fs: { watch: boolean; globInPolicy: boolean };
  snapshot: { filesystem: boolean; memory: boolean; ttlMaxSec?: number };
  fork: "none" | "via-snapshot" | "live-cow";            // Vercel/Daytona/Morph = live-cow
  pause: "none" | "disk" | "disk+memory";                // Runloop=disk, E2B=disk+memory
  network: {
    disable: boolean;
    hostnames: "none" | "sni" | "proxy" | "mitm";        // what allowlisting can see
    cidrs: boolean; wildcard: boolean; dynamic: boolean;
    readOnlyMethods: boolean;                            // Codex "limited"
    credentialInjection: boolean;                        // srt mask / Vercel transform / E2B rules
  };
  ports: boolean; gpu: boolean; maxLifetimeSec?: number;
  coldStartP50Ms?: number;                               // measured by conformance suite, not vendor claims
}

export interface EnvironmentSpec {
  image?: string | { dockerfile: string };               // ignored by process-policy providers
  workdir: string;
  mounts?: Array<{ source: string | BlobRef; target: string; readOnly?: boolean }>;
  env?: Record<string, string>; inheritHostEnv?: boolean | string[];
  resources?: { vcpus?: number; memoryMb?: number; diskMb?: number; gpus?: number };
  fsPolicy: FilesystemPolicy;
  network: NetworkPolicy;
  lifetime?: { idleTimeoutSec?: number; maxSec?: number; onStop?: "destroy" | "snapshot" | "pause" };
  labels?: Record<string, string>;                        // trial id, trace id
}

export interface Environment {
  readonly handle: EnvironmentHandle;                    // { provider, id, region?, stateBlob? } — journal-serializable
  readonly capabilities: EnvironmentCapabilities;
  exec(cmd: string[] | string, o?: ExecOptions): Promise<ExecResult>;
  spawn(cmd: string[] | string, o?: ExecOptions & { pty?: boolean }): Promise<Proc>;
  readonly fs: EnvFs;
  snapshot(o?: { memory?: boolean; label?: string; ttlSec?: number }): Promise<SnapshotRef>;
  fork(o?: { count?: number; network?: NetworkPolicy }): Promise<Environment[]>;  // falls back to snapshot+create
  pause?(): Promise<void>;
  setNetworkPolicy(p: NetworkPolicy): Promise<void>;     // phase switching: setup → agent → verifier
  expose?(port: number, o?: { auth?: "token" | "public" }): Promise<URL>;
  usage(): Promise<ResourceUsage>;                       // cpuMs, activeCpuMs, egressBytes, wallMs
  violations?(since?: number): AsyncIterable<SandboxViolation>; // srt log stream / bwrap EPERM annotation
  destroy(o?: { snapshot?: boolean }): Promise<SnapshotRef | void>;
}

export interface ExecOptions { cwd?: string; env?: Record<string,string>; timeoutMs?: number; user?: string;
  stdin?: string | Uint8Array; signal?: AbortSignal; idempotencyKey?: string; commandId?: string;
  onOutput?: (chunk: { stream: "stdout" | "stderr"; data: Uint8Array }) => void; }
export interface ExecResult { exitCode: number; stdout: string; stderr: string; durationMs: number;
  truncated?: boolean; sandboxDenials?: SandboxViolation[] }

export interface EnvFs {
  read(path: string): Promise<Uint8Array>; readText(path: string): Promise<string>;
  write(path: string, data: Uint8Array | string, o?: { mode?: number }): Promise<void>;
  writeMany(files: Array<{ path: string; data: Uint8Array | string; mode?: number }>): Promise<void>;
  list(path: string, o?: { recursive?: boolean }): Promise<DirEntry[]>; stat(path: string): Promise<Stat | null>;
  rm(path: string, o?: { recursive?: boolean }): Promise<void>; mkdir(path: string): Promise<void>;
  upload(localPath: string, remotePath: string): Promise<void>; download(remotePath: string, localPath: string): Promise<void>;
  watch?(path: string): AsyncIterable<FsEvent>;
}

export interface EnvironmentProvider<Opts = unknown> {
  readonly id: string;                                   // "srt-seatbelt", "e2b", ...
  preflight(): Promise<PreflightReport>;                 // e.g., bwrap userns allowed? Apple silicon + macOS 26?
  capabilities(o?: Opts): EnvironmentCapabilities;
  create(spec: EnvironmentSpec, o?: Opts): Promise<Environment>;
  attach(h: EnvironmentHandle): Promise<Environment | null>;  // null ⇒ gone; caller restores snapshot
  restore(s: SnapshotRef, overrides?: Partial<EnvironmentSpec>): Promise<Environment>;
}
```

Notes:
- **Capability negotiation replaces lowest-common-denominator design.** The planner picks a provider that satisfies the task: `fork: "live-cow"` for best-of-N, `pause: "disk+memory"` for multi-day HITL, `network.hostnames != "none"` for allowlisted tasks. Harbor already does preflight validation like this.
- `fork` must say whether memory was copied. Background processes don't survive filesystem-only restore (Modal and Runloop behavior), so `Proc` handles become invalid after restore and the harness must re-spawn them.
- Local providers without snapshots can *emulate* filesystem snapshots with APFS `clonefile`/`cp -c` on macOS, overlayfs or btrfs on Linux, or git worktrees for repo-only state. Capabilities must mark these as `via-snapshot`, filesystem-only.
- Run stdio MCP servers and LSP servers *through* `Environment.spawn`, so they inherit the same policy as bash. This closes the "MCP server outside the sandbox" hole.

### 7.3 Policies

```ts
export interface FilesystemPolicy {
  read:  { default: "allow" | "deny"; allow?: string[]; deny?: string[] };  // srt semantics: specific wins
  write: { allow: string[]; deny?: string[] };                              // deny-by-default
  protected?: "default" | string[];   // default ⇒ .git/hooks, .git/config, shell rc, .mcp.json, .claude/, .codex/, .agents/, .vscode/
}

export type HostPattern = string;     // "api.github.com", "*.npmjs.org", "**.openai.com", "[::1]:443"
export type NetworkPolicy =
  | { mode: "none" }
  | { mode: "all"; denyPrivate?: boolean }
  | { mode: "allowlist";
      allow: HostPattern[]; deny?: HostPattern[];
      cidrs?: { allow?: string[]; deny?: string[] };
      methods?: "any" | "read-only";                    // Codex limited mode (requires mitm)
      localBinding?: boolean; unixSockets?: string[];   // docker.sock ⇒ lint error unless isolation ≥ microvm
      dnsRebindingProtection?: true;
      secrets?: SecretBinding[];
      onUnknownHost?: "deny" | "ask" };                 // "ask" routes to ApprovalBroker

export interface SecretBinding {
  ref: string;                                          // vault/keychain ref; never materialized in env
  expose: { envVar?: string; file?: string };           // receives a sentinel, not the secret
  inject: { hosts: HostPattern[]; header?: string; format?: string };  // swapped by MITM proxy / provider transform
}
```

Each provider compiles this policy into its native form:
- **srt/Seatbelt/bwrap:** settings JSON plus a proxy that enforces `methods`, `secrets` and `onUnknownHost`.
- **E2B:** `allowOut/denyOut/rules`.
- **Vercel:** `networkPolicy.allow{domain:[{transform}]}/subnets`.
- **Modal:** `outbound_cidr_allowlist` + `outbound_domain_allowlist`.
- **Harbor:** `network_mode/allowed_hosts`.

If a provider cannot enforce a field (for example Modal cannot enforce `methods: "read-only"`), `create()` must **fail closed** or require an explicit `downgrade` acknowledgement that is recorded in the trace.

### 7.4 Browser / computer environments

```ts
export interface BrowserEnv {
  cdpEndpoint(): Promise<string>;                        // local Playwright or Browserbase/CF Browser Run
  snapshot(o?: { filter?: "interactive" | "all"; tabId?: string }): Promise<{ text: string; refs: RefTable }>;
  screenshot(o?: { tabId?: string; region?: [number, number, number, number]; maxLongEdge?: number }): Promise<Image>;
  act(a: BrowserAction): Promise<ActResult>;             // union mirrors browser_toolset member tools
  tabs(): Promise<TabInfo[]>;
}
export interface ComputerEnv {                           // Xvfb/VNC inside an Environment, or cloud desktop
  screenshot(o?: { scaleTo?: { longEdge: number; maxPixels: number } }): Promise<{ image: Image; scale: number }>;
  act(actions: ComputerAction[]): Promise<ActBatchResult>; // stop-at-first-failure semantics
}
```

Provide adapters that turn these into Anthropic `browser_toolset_20260801`/`computer_toolset_20260801` members, the OpenAI `computer` action batch, and Playwright MCP tools. Screenshot scaling rules differ per provider (Anthropic: 1568 px long edge / 1.15 MP), so they belong in the model adapter, not the environment.

### 7.5 Tasks, verifiers, and the eval bridge

```ts
export interface TaskSpec {                             // Harbor-compatible superset
  id: string; instruction: string; environment: EnvironmentSpec;
  phases: { setup?: PhaseSpec; agent: PhaseSpec; verifier: VerifierSpec };  // each can switch NetworkPolicy
  artifacts?: string[]; userSimulator?: AgentSpec;       // τ-bench style
}
export interface VerifierSpec { mode: "shared" | "isolated"; run: string[]; rewardFiles: ["/logs/verifier/reward.json", "/logs/verifier/reward.txt"]; timeoutSec: number }
export interface Trial { task: TaskSpec; harness: HarnessSpec; model: ModelSpec; provider: string; seed?: number }
```

- Import Harbor directories natively and export the toolkit's harness as a Harbor `BaseAgent` and a verifiers `Harness`. That instantly opens Terminal-Bench, the SWE-style suites and the Environments Hub.
- Provide an OpenEnv client adapter for turn-based environments (`reset/step/state`) that wraps them as tools.

### 7.6 ModelGateway (and interception)

```ts
export interface ModelGateway {
  call(req: ProviderRequest, ctx: CallContext): Promise<ProviderResponse>;      // Anthropic Messages / OpenAI Responses / Chat
  stream(req: ProviderRequest, ctx: CallContext): AsyncIterable<ProviderEvent>;
  serveInterception(o: { dialects: Array<"anthropic.messages" | "openai.responses" | "openai.chat">;
                         bind: "loopback" | "tunnel"; rewrite?: InterceptionRules }): Promise<{ baseUrl: string; secret: string }>;
}
```

Every model call, whether from the toolkit's own loop or from an *external* harness binary (Claude Code, Codex) running inside an `Environment`, goes through the gateway. The gateway records native request/response pairs, usage and cost, emits inference spans, and applies sampling overrides and anti-reward-hacking rewrites (the verifiers pattern). Durable adapters wrap `call` as a journal step.

### 7.7 Journal (durable execution port)

```ts
export interface Journal {
  readonly runId: string; readonly replaying: boolean;
  step<T>(name: string, fn: () => Promise<T>, o?: { retry?: RetryPolicy; idempotencyKey?: string;
          effect?: "pure" | "idempotent" | "effectful"; timeoutMs?: number }): Promise<T>;
  sleep(name: string, ms: number | { until: Date }): Promise<void>;
  waitFor<T>(name: string, o: { kind: "approval" | "input" | "event"; schema?: JSONSchema;
             timeoutMs?: number; token?: string }): Promise<T>;   // external resolve(token, value)
  now(): number; random(): number; uuid(): string;
  child<I, O>(name: string, workflow: string, input: I): Promise<O>;
  checkpoint(state: { conversation: MessageRef; env?: EnvironmentHandle; snapshot?: SnapshotRef }): Promise<void>;
  continueAsNew?(state: unknown): never;
}
```

- **Adapters:**
  - `InMemoryJournal` (tests)
  - `SqliteJournal` (local default, DBOS-like semantics)
  - `TemporalJournal` (workflow + activities; Agents-SDK-style routing of model and env ops)
  - `RestateJournal` (`ctx.run`, awakeables, virtual object per session)
  - `DbosJournal`
  - `InngestJournal` (`step.run`, with `step.ai.infer` for gateway calls)
  - `CloudflareJournal` (Workflows `step.do/sleep/waitForEvent`)
  - `VercelWorkflowJournal` (`"use step"` wrappers generated at build time)
  - `LangGraphJournal` (checkpoint-granularity; `waitFor` → `interrupt`)
- **Rules:**
  - Model calls are `idempotent` steps whose results are recorded.
  - `Environment.exec` defaults to `effectful` unless the tool declares otherwise.
  - Streaming goes to the event bus, never the journal.
  - Big payloads go to the blob store.
- **Recovery algorithm for environments:**
  1. `attach(handle)`.
  2. If that returns null, `restore(lastSnapshot)` and re-apply journaled `idempotent` env steps after the snapshot.
  3. If a non-idempotent step is in that window, raise `NeedsHumanRecovery`, routed to the ApprovalBroker.

### 7.8 ApprovalBroker (one HITL model for all protocols)

```ts
export type ApprovalRequest =
  | { kind: "tool"; tool: string; args: unknown; risk: Risk }
  | { kind: "network"; host: string; port?: number; method?: string }
  | { kind: "fs"; path: string; op: "read" | "write" }
  | { kind: "input"; schema: JSONSchema; message: string; url?: string }   // MCP form/URL elicitation
  | { kind: "auth"; resource: string; scopes?: string[] };                  // A2A AUTH_REQUIRED, MCP incremental consent
export interface ApprovalBroker {
  request(r: ApprovalRequest, ctx: { journal: Journal; traceId: string }): Promise<Decision>; // uses journal.waitFor
}
```

The same request can be satisfied by different sources:
- a CLI prompt
- ACP `session/request_permission` / `elicitation/create`
- an AG-UI interrupt with `resume[]`
- an A2A `INPUT_REQUIRED` answer
- an MCP MRTR retry
- a policy engine or classifier (Claude Code auto mode, Codex `auto_review`)

Decisions are journaled and traced as `harness.approval.*`.

### 7.9 Tracer and trajectory

```ts
export interface Tracer {
  workflow<T>(name: string, fn: (s: Span) => Promise<T>): Promise<T>;             // invoke_workflow
  agent<T>(a: { name: string; id?: string; version?: string; conversationId?: string }, fn: (s: Span) => Promise<T>): Promise<T>;
  inference<T>(r: { provider: string; model: string; operation: "chat" | "generate_content" }, fn: (s: Span) => Promise<T>): Promise<T>;
  tool<T>(t: { name: string; callId: string; type: "function" | "extension" | "datastore" }, fn: (s: Span) => Promise<T>): Promise<T>;
  env<T>(op: "exec" | "snapshot" | "fork" | "create" | "destroy", attrs: Record<string, unknown>, fn: (s: Span) => Promise<T>): Promise<T>;
  event(name: `harness.${string}`, attrs: Record<string, unknown>): void;
  contentPolicy: "none" | "attributes" | { upload: (payload: unknown, span: Span) => Promise<string> };
  dialects: Array<"langfuse" | "openinference" | "braintrust">;                     // extra attribute projection
}
export interface TrajectoryStore {
  appendNative(pair: { request: ProviderRequest; response: ProviderResponse; meta: CallMeta }): Promise<void>;
  appendObservation(o: { callId: string; content: unknown; env?: EnvironmentHandle }): Promise<void>;
  exportATIF(runId: string, version?: "ATIF-v1.8"): Promise<object>;
}
```

Propagate `traceparent` into the MCP `_meta`, A2A metadata, sandbox env vars (`TRACEPARENT`) and interception headers, so external harness binaries and MCP servers join the same trace.

### 7.10 Protocol adapters (build order)

1. **MCP client** with multi-revision support (2025-06-18 / 2025-11-25 / 2026-07-28), OAuth (PRM discovery, RFC 8707 resource, CIMD, `iss` validation), MRTR, the Tasks extension, and the Skills extension.
2. **Harness as MCP server:** expose "run agent on task" as an MCP tool that returns a task handle.
3. **ACP agent server:** gives an editor UI for free. An ACP client-backed `Environment` gives editor fs and terminal.
4. **AG-UI emitter** from the event bus.
5. **A2A server/client** (Agent Card generated from harness config and skills).
6. **Harbor/verifiers/OpenEnv bridges** (§7.5).
7. **Claude Managed Agents self-hosted worker adapter:** implement Anthropic's work-queue worker on top of `Environment`, so the same sandbox providers serve Managed Agents sessions.

### 7.11 Defaults matrix (what to ship)

| Scenario | Default provider | Why |
|---|---|---|
| macOS dev, trusted repo, no Docker | `srt-seatbelt` (fs policy + proxy allowlist + masked secrets) | ms startup, real enforcement, same as Claude Code |
| macOS dev, untrusted code / needs Linux parity | `apple-container` (macOS 26, Apple silicon) → else `docker-sandbox` → else cloud | VM boundary without Docker Desktop |
| Linux dev / CI | `srt-bwrap` (+ seccomp), or Docker with `--network none` + proxy sidecar | no daemon needed for bwrap |
| Parallel evals / RL | Harbor-compatible cloud: Modal (GPU), Daytona/E2B (fast, fork), Vercel (fork + transforms), self-hosted k8s agent-sandbox + gVisor/Kata | concurrency + snapshots |
| Tree search / best-of-N over live state | Morph `branch`, Daytona live fork, Vercel `fork` | CoW fork of running env |
| Multi-day HITL agents | Sprites (persistent + checkpoint), E2B pause (memory), Cloudflare Agents + Sandbox backups | cheap idle, resumable |
| Behind a corporate firewall | self-hosted outbound-poll worker (Managed Agents pattern) on k8s agent-sandbox | no inbound connectivity |

### 7.12 Conformance suite (non-negotiable for a pluggable layer)

Every provider must pass a shared test suite:
- **Filesystem:** writes outside allowed roots fail; protected paths stay read-only even inside writable roots.
- **Network:** direct egress bypassing the proxy is blocked; DNS-rebinding to RFC 1918 is blocked; allowlist wildcards behave as documented.
- **Secrets:** sentinel secrets never appear in the child environment or files; injection works only for listed hosts.
- **Processes:** long-running processes and PTY work.
- **Snapshots:** restore round-trips the filesystem (and memory if claimed); fork isolation holds (child writes invisible to parent).
- **Policy switching:** `setNetworkPolicy` takes effect without restart when `dynamic: true`.
- **Metrics:** cold start and exec p50/p95 recorded in a capabilities report.
- **Abuse cases:** `docker.sock` exposure is linted, symlink escapes are blocked, `/proc/self/root` tricks fail, Go TLS binaries still work under Seatbelt.

Codex's `codex sandbox seatbelt|landlock` and srt's CLI are useful reference oracles.

---

## 8. Open questions

1. **MCP revision skew.** How long will major clients and servers stay on stateful 2025-11-25? Should the toolkit's *server* side implement both handshake styles, and how do we test MRTR `requestState` integrity (AEAD keys, TTL, principal binding) in a stateless, horizontally scaled harness?
2. **Sampling's deprecation.** Any design that relied on MCP servers borrowing the host's model must move to direct provider access. Do we offer a gateway-backed "model tool" to MCP servers instead, and how is that authorized?
3. **Tasks everywhere.** MCP Tasks, A2A Tasks, Responses background mode and durable workflow handles overlap. Can one `LongRunningHandle` type with a status enum round-trip cleanly across all four, including `input_required` and `auth_required`?
4. **Memory snapshots vs determinism.** Memory-preserving pause/fork (E2B, Morph, Sprites) makes resume cheap but pulls in hidden state (open sockets, clock skew, cached tokens). When should a fork re-randomize seeds and re-issue credentials?
5. **Seatbelt's future.** `sandbox-exec` is deprecated. If Apple removes or hardens it, is Apple `container` fast enough (cold start, virtiofs I/O on large repos) to become the macOS default? We need our own measurements.
6. **Egress secrets without MITM.** TLS termination breaks pinning and mTLS clients and needs CA trust injection per runtime (Go, Java, Python certifi). Provider-edge injection (Vercel transforms, E2B rules) avoids a local CA but ties us to one provider. Which should be the primary abstraction?
7. **Non-idempotent tool recovery.** Is a three-level `effect` classification enough, or do we need per-tool compensations (sagas) for things like `git push` and deploys?
8. **Trace content in production.** OTel recommends external content storage. What retention and PII redaction policy applies to screenshots and terminal output, which are the largest and most sensitive payloads?
9. **Canonical trajectory.** Is ATIF v1.8 expressive enough for branching (verifiers message graphs), multi-agent episodes, encrypted reasoning and environment snapshots? Or do we store provider-native pairs plus a graph index and treat ATIF as export-only?
10. **Reward hacking via the environment.** Separate verifier containers and interception rewrites help. What is the minimal isolation (network phase switch, artifact whitelisting, hidden tests outside the image) the toolkit should enforce by default for RL use?
11. **Benchmark numbers are volatile.** Cold-start and pricing figures here come mostly from one Aug-2026 third-party benchmark. The toolkit should ship its own `bench` command (TTI, exec latency, snapshot/fork time, concurrency success rate) and store results with provider capability reports.
12. **Governance drift.** MCP, AGENTS.md and (per the A2A site) A2A now sit under Linux Foundation / Agentic AI Foundation umbrellas, while ACP, AG-UI, OpenEnv and Agent Skills have separate governance. Which spec versions do we pin, and what is the upgrade cadence for adapters?
13. **Editor-provided environments (ACP) vs sandbox policy.** When the editor supplies fs and terminal, who enforces write allowlists and egress: the editor, the harness, or both? How are violations reported back over ACP?

---

### Source index (primary)

- **Sandboxing:**
  - [srt](https://github.com/anthropic-experimental/sandbox-runtime)
  - [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing)
  - [Codex security](https://learn.chatgpt.com/docs/agent-approvals-security), [Codex seatbelt policy](https://github.com/openai/codex/tree/main/codex-rs/sandboxing/src), [linux-sandbox](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md), [network-proxy](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/README.md)
  - [Landlock](https://docs.kernel.org/userspace-api/landlock.html)
  - [Apple container](https://github.com/apple/container)
  - [Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/)
  - [k8s agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox)
- **Cloud sandboxes:**
  - [E2B](https://docs.e2b.dev/)
  - [Daytona](https://www.daytona.io/docs/en/snapshots/)
  - [Modal](https://modal.com/docs/guide/sandboxes)
  - [Vercel Sandbox SDK](https://vercel.com/docs/sandbox/sdk-reference)
  - [Cloudflare Sandbox](https://developers.cloudflare.com/sandbox/)
  - [Runloop](https://docs.runloop.ai/)
  - [Morph](https://cloud.morph.so/docs/developers)
  - [Sprites](https://fly.io/sprites/)
  - [Northflank](https://northflank.com/product/sandboxes)
  - [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview)
  - [3p benchmark](https://www.marktechpost.com/2026/08/27/best-agent-sandboxes-2026-cold-start-pricing-network-policy/)
- **Browser:**
  - [Anthropic browser toolset](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool)
  - [computer toolset](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
  - [OpenAI computer use](https://developers.openai.com/api/docs/guides/tools-computer-use)
  - [Playwright MCP](https://github.com/microsoft/playwright-mcp)
  - [Stagehand](https://github.com/browserbase/stagehand)
  - [browser-use](https://github.com/browser-use/browser-use)
- **Eval/RL:**
  - [Harbor](https://github.com/harbor-framework/harbor), [Harbor tasks](https://www.harborframework.com/docs/tasks), [ATIF](https://www.harborframework.com/docs/agents/trajectory-format)
  - [Terminal-Bench 2.0](https://www.tbench.ai/news/announcement-2-0)
  - [verifiers v1 docs](https://github.com/PrimeIntellect-ai/verifiers/tree/main/docs/v1)
  - [OpenEnv](https://huggingface.co/docs/openenv/index)
  - [SWE-smith](https://github.com/SWE-bench/SWE-smith)
  - [τ²/τ³-bench](https://github.com/sierra-research/tau2-bench)
- **Protocols:**
  - MCP: [changelog](https://modelcontextprotocol.io/specification/latest/changelog), [MRTR](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr), [extensions](https://modelcontextprotocol.io/docs/extensions/overview), [Tasks](https://modelcontextprotocol.io/extensions/tasks/overview), [Apps](https://modelcontextprotocol.io/extensions/apps/overview), [Skills](https://modelcontextprotocol.io/extensions/skills/overview)
  - [A2A](https://a2a-protocol.org/latest/specification/)
  - [AG-UI](https://docs.ag-ui.com/concepts/events)
  - [ACP](https://agentclientprotocol.com/protocol/overview)
  - [Agent Skills](https://agentskills.io/specification)
  - [AGENTS.md](https://agents.md/)
  - [Responses conversation state](https://developers.openai.com/api/docs/guides/conversation-state)
  - [Agents SDK](https://openai.github.io/openai-agents-python/)
- **Durable execution:**
  - [Temporal AI cookbook](https://docs.temporal.io/ai-cookbook), [Temporal × Agents SDK](https://github.com/temporalio/sdk-python/blob/main/temporalio/contrib/openai_agents/README.md)
  - [Restate AI](https://docs.restate.dev/ai)
  - [DBOS](https://docs.dbos.dev/python/tutorials/workflow-tutorial)
  - [Inngest step.ai](https://www.inngest.com/docs/features/inngest-functions/steps-workflows/step-ai-orchestration)
  - [Cloudflare Agents API](https://developers.cloudflare.com/agents/api-reference/agents-api/)
  - [Vercel Workflow](https://workflow-sdk.dev/docs/foundations/workflows-and-steps)
  - [LangGraph durable execution](https://docs.langchain.com/oss/python/langgraph/durable-execution)
- **Observability:**
  - [OTel GenAI semconv repo](https://github.com/open-telemetry/semantic-conventions-genai)
  - [Langfuse OTel](https://langfuse.com/integrations/native/opentelemetry)
  - [OpenInference](https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md)
  - [Braintrust traces](https://www.braintrust.dev/docs/guides/traces)
  - [Agents SDK tracing](https://openai.github.io/openai-agents-python/tracing/)
