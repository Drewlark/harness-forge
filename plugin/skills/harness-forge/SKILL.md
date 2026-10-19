---
name: harness-forge
description: Design and build a custom agent harness for a specific task — choose the loop shape, tools, environment/sandbox, hooks, context strategy, verification, autonomy controls (stop gates, goal tracking, stuck detection, budgets, nudges), orchestration topology and evals — then generate it as a runnable harness-forge spec, a TypeScript harness, or a Claude Code/Codex overlay (hooks, subagents, loop scripts). Use when someone wants an agent (or Claude itself) to run a task autonomously or for hours, wants "the right harness" for a job, asks how to structure an agent loop, needs hooks/guardrails/verification for unattended runs, or wants to compare harness configurations.
---

# harness-forge

A harness is **a small loop + the components the task actually needs**. This skill turns a task into that harness, using the harness-forge toolkit (TypeScript, zero runtime deps, Node ≥23.6).

**Running the CLI:** call the launcher by its full path, `"<this skill's base directory>/scripts/hforge" <command>`. It finds the toolkit whether this skill sits in a checkout, is symlinked into `.claude/skills/`, or was installed as a plugin, which copies only the plugin directory (lookup order: `$HARNESS_FORGE_ROOT`, the enclosing checkout, the marketplace clone, `~/harness-forge`). Shell aliases and variables do not carry over between tool calls, so use the full path every time. Start with `doctor`. `hforge --root` prints the toolkit root, written `<root>` below.
```bash
"<this skill's base directory>/scripts/hforge" doctor
```
Below, `hforge` means that launcher. Run it from the *target* project directory, or pass `--cwd <project>`.

## Operating principles (from the research — see references for evidence)

1. **Verification is the spine.** Decide how "done" is proven *before* anything else. The harness, not the agent, owns completion (tests/commands > file checks > fresh-context rubric judge). No verifier → the run can only be trusted as far as the model's claims.
2. **Start minimal, add components for observed failure modes.** Every component encodes an assumption about what the model can't do. Keep `minimal` as the A/B baseline; remove what doesn't measurably help.
3. **Single writer by default.** Multi-agent helps wide read-only work and verifiable best-of-N; it hurts coupled sequential work (−39–70% on planning tasks). Parallel writers need isolated worktrees + a merge gate.
4. **State lives on disk, not in context.** Long work = plan/spec/progress files + git + fresh-context episodes, or epoch-based compaction. Never rely on one giant context.
5. **No human? Replace every nudge explicitly:** autonomy framing, auto-continue on hand-backs, goal tracking with explicit blocked/impossible exits, stuck recovery ladder, budgets with wrap-up, operator kill/steer files, notifications only for needs_human.
6. **Structure beats prompts for safety and integrity.** Sandboxes + protected paths + diff integrity + permission policy. "Don't cheat" prompts alone barely work.
7. **Append-only context, frozen prefix.** Dynamic info is appended; context reduction happens at epoch boundaries. (Cache hit rate is the main cost lever.)

## Workflow

### 1. Profile the task (2 minutes, don't skip)
Answer from the request, the repo and sensible defaults; ask the user only for things that change the design *and* can't be inferred (verification commands, risk tolerance, budget) — and only if a human is present. Use `references/task-analysis.md`:
- Deliverable & **verification** (commands? rubric? metric?)
- Horizon (minutes / hours / multi-session backlog)
- Read vs write; coupling of writes; parallelizable breadth
- Risk / reversibility; untrusted inputs (web, issues, email) × sensitive data × external effects
- Human availability during the run; budget (cost, wall clock)
- Model(s) available (Claude / GPT / open) → model profile

### 2. Choose the delivery mode
| Mode | Use when | How |
|---|---|---|
| **Claude Code overlay** | The worker should be Claude Code itself in a repo (coding, maintenance); you want hooks/subagents/loop scripts around it | `hforge overlay claude-code <spec|blueprint> --dir <repo>` → `.claude/settings.json` hooks, `.claude/agents`, `harness/ralph.sh` |
| **Standalone harness** | Custom tools/models/providers, OS sandbox control, embedding in an app, evals/ablations, precise loop control | `hforge init <blueprint> --out harness.json` → edit → `hforge run harness.json "<task>"`, or a TS file using `buildHarness()` / `Session` |
| **CLI-engine outer loop** | Overnight backlogs using Claude Code/Codex as the per-episode worker with harness-owned verification | `src/engines/outer-loop-cli.ts` (`runCliOuterLoop`) or the overlay's loop script |

### 3. Pick a blueprint, then customize
Run `hforge recommend "<task>" [--verify "<cmd>"]... [--plan PLAN.md] [--metric "<cmd>"] [--read-only] [--subjective] [--high-risk] [--untrusted] [--parallel] [--minutes N] [--human] --out harness.json` and read its rationale and warnings. Blueprints (`hforge blueprints`, `references/blueprints.md`):

| Blueprint | Shape | Typical task |
|---|---|---|
| `minimal` | bare loop | small tasks; A/B baseline |
| `autonomous-coding` | single writer + harness-verified goal | features/fixes in one session |
| `bugfix-repro` | reproduce → fix → prove | bugs, regressions |
| `overnight-backlog` | outer loop of fresh episodes over PLAN.md | backlogs, migrations, greenfield builds |
| `research-report` | read-only + rubric-judged report | investigations, synthesis |
| `doc-writer` | generator–evaluator | docs/specs with a quality bar |
| `metric-optimizer` | keep/discard experiment loop | perf tuning, eval hill-climbing |
| `ops-investigation` | read-only plan mode | incidents, audits |
| `code-review` | fresh-context skeptic | reviewing (agent) changes |

The first four (plus `metric-optimizer`) change code; the last four are read-only apart from their report. The recommender prefers a code-changing blueprint whenever the task asks for changes, even if it also says "analyze", "understand", "explain" or "compare"; `--read-only` overrides that and the output warns when it does. If the recommendation is read-only but the user expects edits, that is a misclassification: switch blueprints.

For a model-refined design, `hforge design "<task>" --context "<repo facts: languages, test commands, layout>" [hints] --out harness.json` runs the recommender, then has a model refine the spec against the live component catalog. The result is validated: known components, real verifiers, limits set. You can also do this refinement yourself with the catalog.

Then adjust components (`hforge components`, `references/components.md`) for the profile: see the failure-mode → component table in `references/autonomy-playbook.md`, context thresholds in `references/context-playbook.md`, sandbox/permission/injection choices in `references/safety-playbook.md`, topology choice in `references/orchestration.md`.

### 4. Make "done" explicit
Add `verifiers` to the spec: `{name, command}` (tests, typecheck, build, a repro script), `{name, files: {...}}`, `{name, judge: {rubric}}` (fresh-context LLM judge; calibrate the rubric on a known-good and a known-bad example), `{name, diffIntegrity: true}`. Wire them into `autonomy/goal` (agent must call `update_goal`; harness verifies) or `autonomy/stop-gate`, and for loops into `outerLoop.taskVerifiers/goalVerifiers/integrity`. Protect the verification assets with `autonomy/protected-paths`.

**Spec cheat sheet** (full schema: `<root>/src/compose/spec.ts`; component options: `references/components.md`):
```json
{
  "name": "routes-async", "blueprint": "autonomous-coding",
  "model": { "provider": "anthropic", "model": "claude-opus-5", "effort": "high" },
  "environment": { "kind": "auto", "cwd": ".", "network": "none" },
  "tools": { "preset": "coding", "add": ["notes"], "remove": ["bash_background"] },
  "prompts": ["autonomous-framing", "anti-reward-hacking"],
  "verifiers": [
    { "name": "tests", "command": "node --test 'test/**/*.test.js'" },
    { "name": "behavior", "judge": { "rubric": "…concrete pass/fail criteria…", "threshold": 0.8 } },
    { "name": "report", "files": { "mustExist": ["REPORT.md"] } },
    { "name": "diff-integrity", "diffIntegrity": true }
  ],
  "components": [
    { "use": "autonomy/goal", "with": { "verifiers": ["tests", "behavior"] } },
    { "use": "autonomy/protected-paths", "with": { "patterns": ["test/**"] } },
    { "use": "autonomy/stuck-detector" }, { "use": "autonomy/auto-continue" }, { "use": "autonomy/operator-controls" }
  ],
  "context": { "strategy": "escalating" },
  "permissions": { "mode": "autonomous", "approver": "deny", "rules": { "deny": ["Bash(git push *)"] } },
  "limits": { "maxCostUsd": 20, "maxWallClockMinutes": 240 },
  "telemetry": { "journal": ".harness/runs/run.jsonl", "console": true }
}
```
For loops, add `"outerLoop": { "tasks": { "markdown": "PLAN.md" }, "taskVerifiers": ["tests"], "integrity": ["diff-integrity"], "git": { "commit": true, "rollbackOnIntegrityFailure": true } }`.

Make sure verifiers can actually fail on the current (unfinished) state and pass on a correct solution. A gate that can't fail is theatre, and one that can't pass traps the agent all night. When the project's own tests are weak, write gate scripts first, for example characterization tests replayed against the baseline, or a mutation check.

### 5. Audit before running
`hforge describe harness.json "<task>"` prints the model/profile, environment, tools, components, verifiers, permissions, limits and the **exact system prompt**. Check: sandbox appropriate for the risk? budget set? verifiers can actually fail? protected paths cover the tests? no component the task doesn't need?

### 6. Pilot, then launch
- `hforge run harness.json "<task>" --dry-run`, then a real run on a small/representative slice with a low `--max-cost`.
- Read the journal: `hforge report <journal.jsonl>` — look for stop-gate blocks, stuck events, denials, compactions, cache hit rate.
- If quality matters, compare against `minimal` on a few tasks: `hforge eval <suite-dir> --spec harness.json --spec minimal.json`. See `references/evaluation.md`. `optimizeHarness` (in `src/evals/optimizer.ts`) iterates spec patches from failure traces, with a holdout gate.
- Launch unattended: `hforge run` / `hforge loop` (outer loop) / overlay loop script, with `autonomy/notify` and operator controls (`AGENT_STOP`, `STEER.md`). Tell the user how to stop, steer and read the morning report.

### 7. Report back
Give the user: the harness shape and why (tie choices to their task), how completion is verified, the safety envelope (sandbox, permissions, budget), how to run/stop/steer it, and known limitations.

## Writing a harness in TypeScript (when the spec isn't enough)
```ts
import { buildHarness } from '<root>/src/compose/build.ts';
import { getBlueprint } from '<root>/src/compose/blueprints.ts';
const spec = getBlueprint('autonomous-coding').build({ verify: ['npm test'], cwd: '/repo', maxCostUsd: 20 });
const h = await buildHarness(spec, { task: 'Implement X', plugins: [myPlugin], tools: [myTool] });
const result = await h.run('Implement X');   // RunResult: status, finalText, usage, reason
```
Lower level: `new Session({ provider, model, env, tools, plugins, hooks, context, permissions, sinks }).run(prompt)`. Custom components are `HarnessPlugin`s (hooks + tools + system sections). Rules: never edit the transcript (use `addContext`), policy hooks for anything security-relevant, emit custom events for decisions. See `<root>/docs/ARCHITECTURE.md` and `<root>/docs/CONVENTIONS.md`.

## References (load as needed)
- `references/task-analysis.md` — profiling questions → harness decisions
- `references/blueprints.md` — every blueprint, its components and evidence
- `references/components.md` — full component catalog with when-to-use / avoid / overhead
- `references/autonomy-playbook.md` — running without humans: loop shapes, verification, stuck detection, budgets, nudges, failure-mode → mitigation table, default thresholds
- `references/context-playbook.md` — context budgets per model, masking vs summary vs reset, caching rules
- `references/safety-playbook.md` — sandboxes, permission rules, approvers, prompt-injection patterns, reward-hacking guards
- `references/orchestration.md` — single vs multi-agent evidence, topology selection matrix
- `references/overlays.md` — Claude Code / Codex overlays: hooks, subagents, loop scripts
- `references/evaluation.md` — piloting, pass@k vs pass^k, ablations, regression suites
- `references/prompt-snippets.md` — attributed prompt building blocks (continuation, completion audit, …)
- `references/framework-gaps.md` — what ADK, Mastra, LibreChat, LangGraph and others get wrong, and how this toolkit differs
