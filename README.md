# harness-forge

[![CI](https://github.com/Drewlark/harness-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/Drewlark/harness-forge/actions/workflows/ci.yml)
[![Node ≥23.6](https://img.shields.io/badge/node-%E2%89%A523.6-brightgreen.svg)](package.json)

**Build the agent harness a task needs, on demand, from small components you can measure and remove.**

The model's harness matters about as much as the model:
- LangChain gained +13.7 points on Terminal-Bench 2.0 by changing only the harness.
- On the same model, Factory's harness scored 58.8% against Claude Code's 43.2%.
- An edit-format change alone moved one model from 6.7% to 68.3%.

Different tasks need different harnesses. A bug fix, an overnight backlog, a research report, an incident investigation and a metric-optimization loop each want a different loop shape, verification, context strategy, safety envelope and topology. harness-forge is a toolkit plus a Claude Code skill for assembling exactly that. Every design decision is grounded in the research under [`research/`](research/).

- **A small, readable loop.** It keeps an append-only transcript per epoch, a frozen prefix, typed statuses, tiered hooks, transcript validation and durable `defer`.
- **Components for everything else:**
  - verification and goal tracking
  - stuck detection and loop judging
  - budgets and nudges
  - integrity guards and operator controls
  - git checkpoints, journals/resume and outer loops
  - context strategies
  - sandboxes and worktrees
  - permission rules, approvers and injection defenses
  - subagents and topologies
  - MCP, skills, memory
  - telemetry and evals
  - Claude Code/Codex overlays
- **Blueprints** for common task archetypes, plus a **recommender** that maps a task to a harness with its reasoning.
- **No human needed to nudge.** Every human nudge is replaced by a mechanism: auto-continue, harness-verified completion, explicit blocked/impossible exits, a recovery ladder, budgets with wrap-up, and kill/steer files.
- **Zero runtime dependencies.** TypeScript runs directly on Node ≥23.6. Provider SDKs are optional peer dependencies.

## Quick start

```bash
npm install                          # dev deps: typescript, @types/node, provider SDKs (optional peers)
node src/cli/main.ts doctor          # runtimes, SDKs, sandboxes, API key presence
node src/cli/main.ts blueprints      # task archetypes
node src/cli/main.ts recommend "Fix the crash when parsing empty CSV files" --verify "npm test" --out harness.json
node src/cli/main.ts describe harness.json "Fix the crash…"   # audit: tools, components, verifiers, exact system prompt
node src/cli/main.ts run harness.json "Fix the crash when parsing empty CSV files" --cwd ../myrepo --max-cost 5
node src/cli/main.ts report ../myrepo/.harness/runs/<run>.jsonl
```

Alias it with `alias hforge="node $PWD/src/cli/main.ts"`.

No API key? These examples use a scripted model:
- `node examples/01-scripted-session.ts`: core loop and stop gate
- `node examples/02-custom-component.ts`: writing a component
- `node examples/04-orchestrator-workers.ts`: fan-out
- `node examples/05-ablation.ts`: measuring whether each component improves results enough to justify its cost
- `node examples/06-judge-audit.ts`: auditing an LLM judge for position bias, rotation instability, intransitivity and agreement with a reference (set `JUDGE_BASE_URL`/`JUDGE_MODEL` to audit a real model)
- `SYNTHCHRON_DIR=… node examples/07-synthchron.ts`: a generated eval suite (synthetic language-family reconstruction) worked in a shell, graded by a program on the host so the answer never enters the workspace

### Let a model design the harness
```bash
hforge design "Migrate our 40 Express handlers from callbacks to async/await overnight, behavior identical" \
  --context "TypeScript, jest (npm test), tsc, handlers in src/routes" --out night.json
hforge describe night.json "…"      # audit before running
```
The designer starts from the heuristic recommendation, then refines the spec against the live component catalog. The result is validated: only known components, real verifiers, and limits set for unattended runs. It is repaired automatically when validation fails.

### Compare harnesses on your own tasks
```bash
hforge eval examples/eval-suite --spec minimal --spec autonomous-coding --verify "node test_local.mjs" --trials 3
```
The report covers paired statistics (pass@1 CI, pass^k, sign test), cost per success and the Pareto frontier.
Before trusting a suite, check it: `hforge check-suite <dir>` runs a no-op agent (every task must fail) and each task's reference solution (every task must pass), so broken graders don't show up as model results. [`examples/js-maintenance-suite`](examples/js-maintenance-suite) is an 8-task suite with hidden tests used for the local-model runs in the validation log. `optimizeHarness` (in `src/evals/optimizer.ts`) iterates spec patches from failure traces and gates changes on a holdout set. Live results are recorded in [`docs/VALIDATION.md`](docs/VALIDATION.md).

### Overnight backlog
```bash
hforge init overnight-backlog --verify "npm test" --verify "npx tsc --noEmit" --max-cost 50 --max-minutes 480 --out night.json
# PLAN.md: "- [ ] item" lines, each one verifiable unit; SPEC.md; AGENTS.md with build/test commands
hforge loop night.json --cwd ../myrepo
# stop:  touch ../myrepo/AGENT_STOP      steer: echo "focus on the parser" > ../myrepo/STEER.md
```
Each episode starts with a fresh context and works one task. The harness verifies the task, commits it when green, rolls back on integrity violations, parks tasks after 3 failures, and opens a circuit breaker after 5 consecutive failures. It warns as the budget runs down, gives a wrap-up turn, then stops.

### Configure Claude Code itself (overlay)
```bash
hforge overlay claude-code autonomous-coding --verify "npm test" --dir ../myrepo --dry-run   # show planned files
hforge overlay claude-code autonomous-coding --verify "npm test" --dir ../myrepo
```
This generates `.claude/settings.json` hooks (stop gate, protected paths, loop detection, kill switch, steering, budget, commit-on-stop), subagents, skills, a CLAUDE.md section, and a `harness/ralph.sh` outer loop. It merges safely with existing settings.

### In code
```ts
import { buildHarness, getBlueprint } from 'harness-forge';

const spec = getBlueprint('autonomous-coding').build({ verify: ['npm test'], cwd: '/repo', maxCostUsd: 20 });
const harness = await buildHarness(spec, { task: 'Add rate limiting to the API client' });
console.log(harness.describe());
const result = await harness.run('Add rate limiting to the API client');
// result.status: completed | unverified | blocked | impossible | stuck | budget_exceeded | deferred | …
```

Lower level:
```ts
import { Session, AnthropicProvider, LocalEnvironment, fsTools, bashTool, goalTracker, stuckDetector, commandVerifier, escalatingContext } from 'harness-forge';

const ctx = escalatingContext();
const session = new Session({
  provider: new AnthropicProvider(), model: 'claude-opus-5',
  env: new LocalEnvironment({ cwd: '/repo' }),
  tools: [...fsTools(), bashTool()],
  plugins: [goalTracker({ objective: 'Make the test suite pass', verifiers: [commandVerifier({ command: 'npm test' })] }), stuckDetector(), ...ctx.plugins],
  context: ctx.strategy,
});
const result = await session.run('Make the test suite pass without modifying tests');
```

## The skill

`plugin/` is a Claude Code plugin containing:
- the `harness-forge` skill: a workflow plus 11 reference playbooks
- a `/forge` command
- a `harness-architect` subagent

To install the plugin (skill, command and subagent), add this repo as a marketplace:
```bash
claude plugin marketplace add Drewlark/harness-forge
claude plugin install harness-forge@harness-forge
```
Or symlink just the skill into a project:
```bash
mkdir -p .claude/skills && ln -s /path/to/harness-forge/plugin/skills/harness-forge .claude/skills/harness-forge
```
The skill runs the CLI through `plugin/skills/harness-forge/scripts/hforge`, which finds the toolkit in this order: `$HARNESS_FORGE_ROOT`, the checkout the skill lives in, the marketplace clone, then `~/harness-forge`. A plugin install copies only `plugin/`, so the launcher uses the marketplace clone. Run `npm install` in whichever checkout it finds if you want the provider SDKs; `hforge --root` prints the path.
Then ask: *"Design a harness to migrate our API handlers to the new router overnight"*, or run `/forge <task>`.

## Blueprints

A blueprint is a starting spec for one kind of task. They fall into two groups, and the group decides what the harness is allowed to do.

**Harnesses that change code.** The agent edits files and the harness proves the change with commands, tests, and diff integrity checks.

| Blueprint | Shape | Typical task |
|---|---|---|
| `minimal` | bare loop | small tasks; A/B baseline |
| `autonomous-coding` | single writer, harness-verified goal | features and fixes that fit one session |
| `bugfix-repro` | reproduce, fix, prove | bugs, regressions |
| `overnight-backlog` | outer loop of fresh episodes over PLAN.md | backlogs, migrations, greenfield builds |
| `metric-optimizer` | keep/discard experiment loop | performance tuning, eval hill-climbing |

**Harnesses that only read and report.** The agent has no write access beyond its deliverable, and a fresh-context judge grades the result against a rubric.

| Blueprint | Shape | Typical task |
|---|---|---|
| `research-report` | read-only search plus a report file | investigations, synthesis |
| `doc-writer` | generator and evaluator | docs and specs with a quality bar |
| `ops-investigation` | read-only plan mode | incidents, audits |
| `code-review` | fresh-context skeptic | reviewing agent changes |

`hforge recommend` maps a task description to a blueprint. When a task mixes research verbs with a request for code changes ("analyze the crash and fix it", "understand the parser and refactor it"), the code-changing blueprint wins, because a read-only harness cannot complete the task. The `--read-only` hint overrides this and the recommendation warns when it does. The recommendation is a first guess to check with `hforge describe`, not a verdict.

## Validation

- [`docs/VALIDATION.md`](docs/VALIDATION.md): what has been verified, and how, from scripted tests to unattended live runs.
- [`docs/AUDIT.md`](docs/AUDIT.md): an adversarial audit in which reviewers had to prove each bug with a failing test before it was fixed. It found 70 bugs, including a sandbox escape and several ways to finish without passing verification.
- [`docs/LOCAL-MODELS.md`](docs/LOCAL-MODELS.md): running harnesses on Ollama, LM Studio and llama.cpp, with numbers measured on an M6 Mac mini.

## Concepts

| Concept | What it is |
|---|---|
| **Session** | The loop: model → tools → results (+ appended context) → stop hooks. [`src/core/session.ts`](src/core/session.ts) |
| **Epoch** | An append-only transcript segment. Context strategies start new epochs instead of editing history, which is cache-friendly and preserves thinking blocks. |
| **Hooks** | Lifecycle events with `policy` (always runs, fails closed), `transform` and `observer` tiers. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). |
| **Plugin / component** | A bundle of hooks, tools, system sections and middleware. Registry entries record when to use it, when to avoid it, the evidence and the overhead. [`docs/COMPONENTS.md`](docs/COMPONENTS.md) |
| **Verifier** | Harness-run proof of done: command, file, todo, rubric judge or diff integrity. |
| **HarnessSpec** | A JSON plan of a harness. Blueprints produce specs, the CLI runs them, and evals compare them. |
| **Environment** | Where tools act: memory, local, seatbelt, bwrap, docker, worktree or remote. |
| **Profile** | Per-model tuning: edit format, todo tool, read-before-edit, result caps, prompt style. |

## Repository map

```
src/core          loop, hooks, schema, types (the stable contracts)
src/providers     Anthropic, OpenAI-compatible, scripted; retry/fallback/router/recorder middleware
src/tools         read/write/edit/multi_edit, apply_patch, bash (+background), glob/grep, todo
src/autonomy      verifiers, stop gate, goal tracker, stuck detector, loop judge, budget, nudges,
                  integrity guards, human proxies/approvers, git checkpoints, journal/resume, outer loop, notify
src/context       epoch strategies (mask/summarize/handoff/escalating/sliding/native), profiles, artifact tracker
src/env           sandboxes (seatbelt, bwrap, docker), worktrees, snapshots, remote adapter, conformance suite
src/guardrails    permission rules, shell analysis, dangerous commands, secrets, rule-of-two, quarantine,
                  MCP pinning, Claude-format command hooks, action monitor
src/orchestration subagents, topologies (pipeline, fan-out, orchestrator-workers, best-of-N, evaluator-optimizer,
                  map-reduce, debate, router, tournament), topology selector, task board
src/integrations  MCP client, skills, instruction files, memory, web fetch, misc tools
src/telemetry     console, metrics, OTel GenAI export, run reports, trajectories
src/evals         suites, graders, runner, pass@k/pass^k stats, comparisons, ablations, failure analysis
src/overlays      Claude Code / Codex overlay generators + standalone hook scripts
src/engines       drive `claude -p` / `codex exec` as episode runners
src/compose       spec, registry, build, blueprints, recommender, model profiles
src/cli           hforge
plugin/           Claude Code plugin: skill, command, subagent
research/         8 research reports behind the design (Sept 2026)
docs/             architecture, conventions, component catalog
examples/         runnable examples
```

## Research
| Report | Topic |
|---|---|
| [01](research/01-production-harness-internals.md) | Production harness internals: Claude Code, Codex, Gemini CLI, opencode, Aider, OpenHands… |
| [02](research/02-autonomous-long-running.md) | Autonomous long-running harnesses: Ralph, Stop hooks, /goal, verification, stuck detection, durability |
| [03](research/03-environments-protocols-durability.md) | Sandboxes, cloud environments, MCP/A2A/ACP, durable execution, observability |
| [04](research/04-adk-mastra-librechat.md) | Google ADK, Mastra, LibreChat: architecture and deficiencies with issue evidence |
| [05](research/05-framework-landscape-deficiencies.md) | LangGraph, OpenAI Agents SDK, Vercel AI SDK, Pydantic AI, CrewAI, AutoGen/MAF, Letta, … + 12-factor agents |
| [06](research/06-context-memory.md) | Context rot, caching, compaction strategies, retrieval, memory systems |
| [07](research/07-hooks-guardrails-security.md) | Hook systems across harnesses, unified event model, permissions, prompt injection, reward hacking |
| [08](research/08-orchestration-and-harness-evals.md) | Orchestration topologies with evidence; harness evaluation methodology and automated optimization |

## Development
```bash
npm test                 # all tests (scripted models, no network or API keys)
npm run typecheck        # tsc --noEmit
npm run gen-docs         # regenerate component/blueprint/snippet catalogs
```
CI runs these on every push and pull request and fails if the generated catalogs are stale. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the workflow and [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) for the rules new components follow. Changes are tracked in [`CHANGELOG.md`](CHANGELOG.md).

## License
All rights reserved. This code is not licensed for redistribution or reuse.
