# Task analysis → harness decisions

Profile the task first. Each question maps to concrete harness choices. Fill it from the request, the repository and defaults. Ask a human only when an answer changes the design, can't be inferred, and a human is actually present.

## The profile

| # | Question | How to estimate | Drives |
|---|---|---|---|
| P1 | **How is "done" proven?** | Existing tests/build/typecheck? A repro script? A metric? Only human judgment? | verifiers; goal vs stop-gate; judge rubric; whether autonomy is safe at all |
| P2 | **Horizon** | Minutes, one session (≲3 h), or a backlog/multi-session effort? | single session vs outer loop; context strategy; budgets |
| P3 | **Read or write?** | Does it mutate files, systems, or external services? | tool preset; plan mode; sandbox; permissions |
| P4 | **Write coupling** | Do parts share implicit decisions (architecture, style)? Or separable ownership + dense tests? | single writer vs worktree workers |
| P5 | **Breadth** | Many independent sources/files/items? Material ≫ context window? | orchestrator–workers; map-reduce |
| P6 | **Oracle gap** | Would several independent attempts plus a verifier beat one attempt? | best-of-N |
| P7 | **Subjectivity** | Quality judged by rubric/preference, not pass/fail? | generator–evaluator with a fresh-context judge |
| P8 | **Risk / reversibility** | Prod systems, money, messages, deletes, pushes? | sandbox strength; approver; defer-and-notify; forbid rules |
| P9 | **Untrusted inputs** | Web pages, issues, emails, third-party repos/instructions? | rule-of-two gate; quarantine; secret redaction; network policy |
| P10 | **Human availability** | Will anyone answer during the run? | autonomous framing; ask-human oracle; deny-and-continue; notifications |
| P11 | **Budget** | $ and wall clock per task; latency needs | limits; effort; utility model; topology cost multipliers |
| P12 | **Model** | Which model family is available? | model profile: edit format, todo tool, read-before-edit, thresholds |
| P13 | **Tool count** | >10 tools or >10K tokens of tool definitions? | tool search/deferral, fewer broader tools, MCP filtering |

## Decision rules

**Verification (P1)**
- Commands exist → `{name, command}` verifiers. Use `autonomy/goal` for single sessions and `outerLoop.taskVerifiers` for loops. Protect the test files.
- Bug with a symptom but no test → `bugfix-repro`: the agent must create the reproduction first.
- Metric → `metric-optimizer`. The evaluation must be read-only (`protected-paths`) and outside the agent's writable tree if possible.
- Subjective → `{name, judge: {rubric}}` in a fresh context. Calibrate the rubric on one good and one bad example, and set the threshold at 0.8 or higher.
- Nothing checkable → keep the run short and supervised. Don't run it for hours unattended.

**Horizon (P2)**
- Minutes: `minimal` (or `autonomous-coding` without the loop judge).
- One session: `autonomous-coding` with `context.strategy: escalating`.
- Backlog / more than one context window: `overnight-backlog`. Keep PLAN.md items to one verifiable unit each ("one sentence without 'and'"), plus SPEC.md and AGENTS.md for build/test commands.

**Topology (P3–P7)**, detailed in `orchestration.md`
- Sequential or coupled work, or a single-agent baseline ≥45% → single agent.
- Wide, read-only work → orchestrator plus read-only workers (budget ~15× tokens).
- Corpus ≫ context → map-reduce with schema-validated map outputs.
- Verifiable work with an oracle gap → best-of-N in forked environments, selected by verifier.
- Subjective → generator–evaluator.
- Separable writes with dense tests → worktree workers with tests as the merge gate.

**Safety envelope (P8–P9)**, detailed in `safety-playbook.md`
- Any autonomous file or shell work → OS sandbox (`environment.kind: auto` → seatbelt/bwrap). Network `none` unless needed, otherwise an allowlist.
- Irreversible external actions → forbid, or defer and notify a human. Never auto-approve them.
- Untrusted inputs, sensitive data and external effects all together → break the trifecta: remove one leg, add the rule-of-two gate, or quarantine untrusted content.

**Autonomy (P10)**
- No human → `autonomous-framing` prompt, `autonomy/auto-continue`, `autonomy/goal` (blocked/impossible exits), `autonomy/stuck-detector`, `permissions.approver: deny` (or `model` for mid-risk shell use), `autonomy/operator-controls`, `autonomy/notify` (needs_human only).
- Human present → `permissions.mode: interactive`. `ask-human` routes to them, with an oracle fallback on timeout.

**Budget (P11)**
- Always set `limits.maxCostUsd` and `maxWallClockMinutes` for unattended runs.
- Pick a cheap `utilityModel` for judges, approvers and summaries only if the user accepts the quality trade-off.

**Model (P12)**
- The profile is chosen from the model id. GPT/Codex models get `apply_patch`. Frontier Claude models skip the todo tool.
- Open-weight models get explicit prompts and read-before-edit.

## Red flags that should change the plan
- There is no verification and the run is meant to be long and unattended. Push back, or build a verifier first.
- The task needs writes plus untrusted input plus secrets, all autonomous. Redesign, for example with quarantine or a human approval step.
- Parallel writers without isolation. Use worktrees, or serialize the writes.
- Expected cost is far above the budget. Reduce scope, lower effort, or use a cheaper utility model.
- The agent can edit its own verifiers, harness config or journal. Protect those paths.
