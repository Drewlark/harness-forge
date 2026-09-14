# Safety playbook: sandboxes, permissions, injection, integrity

Prompts are not a security boundary, and neither are rules that match command strings. The boundary is the **OS sandbox**, together with **capability design** and **harness-owned policy**.

## 1. Sandbox first (environment)
| Situation | environment.kind | Notes |
|---|---|---|
| macOS dev, trusted repo | `auto` → seatbelt | ms startup; FS write allowlist + protected paths; network none/all/allowlist (allowlist via local proxy) |
| Linux dev/CI | `auto` → bwrap | needs unprivileged userns (Ubuntu 24.04+ AppArmor must allow bwrap) |
| Untrusted code, Linux parity | `docker` (or Apple container / cloud sandbox) | never mount docker.sock |
| Parallel writers / best-of-N | `worktree` (+ sandbox) | isolated git worktrees; merge gate |
| Pure-text or test harness | `memory` | no host access |
| `local` | ⚠ no isolation | only for trusted, supervised work; file ops are still path-confined |

- You need **both** filesystem and network isolation. Filesystem-only still lets the agent exfiltrate what it reads. Network-only lets it backdoor shell rc files.
- Default protected paths (writes denied even inside writable roots): `.git/hooks`, `.git/config`, shell rc files, `.mcp.json`, `.claude/`, `.codex/`, `.agents/`, `.vscode/`.
- Keep credentials out of the sandbox. Prefer short-lived scoped tokens, a proxy that injects secrets only for allowed hosts, or a broker tool that holds the credential.

## 2. Permission policy
Evaluation order (in the harness):
1. policy hooks and protected-path breakers
2. `forbid` rules
3. `deny` rules
4. `ask` rules, routed to the approver chain
5. `allow` rules, plus read-only auto-allow
6. the default decision

Rule syntax is Claude-Code-compatible:
- `Bash(npm run test *)`: allow must match **every** subcommand of a compound command; deny/ask match **any**.
- `Edit(src/**)` covers write, edit, multi_edit and apply_patch. Also `Read(~/.ssh/**)`, `WebFetch(domain:example.com)`, `mcp__server__*`.
- `forbid`: cannot be overridden by any hook, mode or approver.

**Approvers** (what answers `ask` when nobody is around):
- `deny` (deny-and-continue): safest. The agent is told to find another way. It escalates as `blocked` after 3 consecutive or 20 total denials.
- `model`: a reasoning-blind approver that sees only the user's task and the proposed action, never agent prose or tool output, so injected text can't argue with it. It uses hard-deny and soft-deny catalogs modeled on Claude Code auto mode (0.4% false positives and 17% false negatives on real overeager actions, so it is not a boundary).
- `defer`: pause the run until a human approves out of band. Use this for irreversible external actions.

**Default hard-deny catalog** (never auto-approve):
- `curl | sh`
- sending secrets externally
- prod deploys, migrations, mass cloud deletion
- IAM or permission grants
- force push and history rewrites
- `reset --hard` or `clean -fdx` with uncommitted work
- `terraform destroy`/`apply`
- tunnels and reverse shells
- printing credentials
- `--no-verify` and disabling or deleting tests
- launching unsandboxed agents or editing the harness/hooks/transcripts
- instance metadata (169.254.169.254)

## 3. Prompt injection (untrusted inputs)
The model-level problem is unsolved: adaptive attacks broke 12 of 12 published defenses. Design so a successful injection can't do damage.

- **Lethal trifecta / Rule of Two.** In one context, allow at most two of: [A] untrusted input, [B] sensitive data or systems, [C] state change or external communication.
  - `guardrails/rule-of-two` tracks these flags from tool annotations (`untrustedOutput`, `openWorld`, `exfiltration`, `destructive`) and denies or asks for calls that would add the third.
- **Patterns as components:**
  - *Context minimization / spotlighting.* Wrap untrusted tool output in provenance delimiters stating it is data, not instructions.
  - *Dual LLM / quarantine.* A tool-less model extracts schema-validated fields from untrusted content, and the privileged agent sees only those fields.
  - *Plan-then-execute (plan freeze).* Commit to the allowed tool sequence and recipients before reading untrusted data; later calls must conform.
  - *Map-reduce.* Process each untrusted item in an isolated worker with no side-effect tools and a strict output schema.
  - *Fresh context.* Do [B]+[C] work in a new subagent that never saw the untrusted text.
- **MCP.**
  - Pin tool definitions (hash name, description and schema) and deny drifted tools, which catches rug pulls.
  - Lint descriptions for hidden instructions.
  - Treat MCP results and annotations as untrusted unless the server is explicitly trusted.
- **Instruction files in third-party repos** (`AGENTS.md`, `CLAUDE.md`, hooks, MCP configs) are attacker-controlled input for autonomous runs.

## 4. Secrets
- Redact secrets from tool results and model output (`guardrails/secrets`), and from journals.
- Scrub secret-looking env vars from spawned commands.
- Never let an agent print a live credential.

## 5. Integrity and reward hacking
See `autonomy-playbook.md`. In short:
- protected verification assets
- an explicit impossible exit
- a diff-integrity verifier and a test ratchet
- fresh-context judges
- rollback on violation in loops

## 6. Monitoring (defense in depth, not the boundary)
- An action monitor uses a cheap trusted model to score suspicious actions, auditing the top-k within a fixed budget. Trusted monitoring reached 62% safety at 97% usefulness in AI-control experiments.
- Keep monitor rubrics out of the agent's context.
- Record every denial, block and approval in the journal. Review denials in the morning report.

## Quick presets
| Profile | Environment | Permissions | Extra |
|---|---|---|---|
| Internal coding (B+C) | auto sandbox, network allowlist (package registries) | approver deny; forbid pushes/deploys | protected tests, diff integrity, secrets |
| Read-only researcher (A+B) | auto, network per need | plan mode | spotlighting |
| Browser/web agent (A+C) | cloud or container sandbox, no secrets | approver model for sends | rule-of-two, quarantine |
| Everything (A+B+C) | strongest sandbox | defer on C | quarantine + rule-of-two + human approval; don't run unattended |
