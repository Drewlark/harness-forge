# harness-forge

[![CI](https://github.com/Drewlark/harness-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/Drewlark/harness-forge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node ≥23.6](https://img.shields.io/badge/node-%E2%89%A523.6-brightgreen.svg)](package.json)

harness-forge is a TypeScript toolkit for building the control loop around an LLM agent (its *harness*) out of small, optional components, choosing the components to fit the task, and measuring whether each one helps. It includes a Claude Code plugin that designs a harness for a described task, and a generator that installs the same controls into Claude Code or Codex as hooks.

It was built to answer a practical question: **what does an agent need around it to run a real task unattended, and how do you check that each piece is worth its cost?**

**Measured result:** in a [preregistered experiment](#measuring-the-central-claim) with two small models (288 runs), agents without the harness reported "done" on every impossible task they were given; with the harness verifying completion, they never did, and reported those tasks as impossible instead. Telling the models the same rules in the prompt fixed fewer than half of those reports. The limits of this result are stated with it.

## Why the harness matters

The same model scores very differently depending on the harness around it:

- On Terminal-Bench 2.1, GPT-5.4 scored 77.3% in Codex CLI and 54.8% in the generic Terminus 2 harness. Gemini 3 Pro went the other way: 73.9% in Terminus 2 and 65.8% in Google's own Gemini CLI ([leaderboard](https://snorkel.ai/leaderboard/terminal-bench-2-1/)).
- LangChain raised its agent from 52.8% to 66.5% on Terminal-Bench 2.0 by changing only the harness, with the model held fixed ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)).
- A controlled study in October 2026 found that model *rankings* reverse across harnesses: on Terminal-Bench 4, Claude Opus 5 led GPT-6 Astra by 8 points in OpenHands and trailed it by 30 points in another harness ([arXiv 2610.00917](https://arxiv.org/abs/2610.00917)).

That study also shows the most common way unattended agents fail. In 35 failed runs of one configuration, every final report claimed all requirements were verified, and the grader disagreed. An agent left alone also tends to loop, stop to ask permission nobody is there to give, weaken the tests it is supposed to pass, or spend past its budget.

Production harnesses handle some of this, but each one is a fixed design. Different tasks need different controls: a bug fix needs a reproduction and protected tests, an overnight backlog needs fresh-context episodes and git checkpoints, and a research report needs a judge instead of a test suite. Each control also costs tokens and was added to make up for something a model could not do, and those assumptions go stale as models improve; Anthropic has removed harness features from Claude Code for exactly this reason ([research/01 §1](research/01-production-harness-internals.md)). So the controls should be separate parts you can add, remove and measure.

None of this shows that harnesses built with this toolkit score better than Claude Code, Codex or any other agent; they have not been benchmarked against them. The evidence shows that harness choices change results and that the best choice depends on the model and the task. The reasonable response is to measure a harness on your own tasks instead of assuming it helps, and the toolkit is built to make that measurement cheap.

What has been measured is the toolkit's central mechanism. In a [preregistered experiment](#measuring-the-central-claim) (288 runs, two models, $0.95), agents in a bare loop reported "done" on all 24 attempts at impossible tasks; with the toolkit's advice added to the prompt, 10 of 24; with the harness checking completion, none, and all 24 were reported as impossible instead.

## What it does

**1. The harness decides when the task is done, not the model.** The agent can claim the work is complete, blocked or impossible, but a claim of completion is accepted only after the harness runs your checks (test commands, file checks, a rubric judge in a fresh context, a scan of the diff for weakened tests). If the checks fail, the failure output goes back to the agent and the run continues. Every run ends with a typed status (`completed`, `unverified`, `blocked`, `impossible`, `stuck`, `budget_exceeded`, …), so a script can tell "finished and verified" apart from "stopped".

**2. Controls for running without a human.** Each is a separate component:

| Problem | Component |
|---|---|
| Agent stops early or asks permission | auto-continue nudges, deny-and-continue approvals, explicit blocked/impossible exits |
| Agent repeats itself or oscillates | stuck detector with an escalating recovery ladder; optional model-based loop judge |
| Agent edits the tests or the evaluator | protected paths (enforced on file tools and parsed shell commands), diff integrity scan |
| Runaway cost or time | budgets in dollars, turns and wall clock, with a warning and a wrap-up turn |
| Context fills up | epoch-based context strategies: mask old tool output, then summarize, then hand off to a fresh context |
| Long tasks need fresh context | outer loop over a task list: one task per episode, verify, commit when green, park after repeated failures |
| Crashes and interruptions | JSONL journal and resume; git checkpoints |
| Operator needs to stop or redirect it | kill file (`AGENT_STOP`) and steer file (`STEER.md`) |
| Unsafe actions | sandboxed environments, permission rules, shell command analysis, secret scanning |

**3. Measurement.** An eval runner compares harness configurations on your own task suite. It runs several trials per task in fresh environments and reports pass@1 with a confidence interval, pass^k (did it succeed on *every* trial), a paired sign test against a baseline, cost per success, and which configurations sit on the cost/success Pareto frontier. Ablations remove one component at a time to show whether it pays for itself.

**4. The same controls inside Claude Code and Codex.** `hforge overlay` writes hook scripts and settings into a repository so that Claude Code (or Codex) gets the stop gate, test protection, loop detection, budget, kill switch and commit-on-stop behavior without using this library's loop.

**5. Help choosing.** Nine blueprints cover common task types, `hforge recommend` maps a task description to one with its reasoning, and `hforge design` asks a model to refine the choice against the component catalog and validates the result.

## How it works

![The session loop, the components that plug into it, and the environments that run its tools](docs/architecture.svg)

The main design decisions are below. The full list, with the evidence behind each, is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

- **The transcript is append-only within an epoch.** Reminders, verifier feedback and steering are appended, never spliced into earlier turns. This keeps the prompt cache valid, and current Claude models invalidate their thinking blocks when earlier turns are edited. Context is reduced only by starting a new epoch from a seed.
- **Hooks have three tiers with stated guarantees.** `policy` hooks always run and fail closed, `transform` hooks can modify or short-circuit, `observer` hooks can only add context. A deny from one hook cannot be overridden by a later one. (In Google ADK, the first callback to return a value skipped the rest, including governance checks; see [research/04](research/04-adk-mastra-librechat.md).)
- **The harness owns facts; the agent makes claims.** Completion, blocked and impossible are checked by harness code. Budgets and run status are harness state, not something the model reports.
- **Unknown states stop.** An empty or unrecognized model response ends the run after a bounded number of retries instead of looping.
- **No runtime dependencies.** Provider SDKs are optional and loaded lazily. Requests are plain data, so tests can show exactly what is sent.

| Concept | What it is |
|---|---|
| Session | The loop: model → tools → results → stop hooks. [`src/core/session.ts`](src/core/session.ts) |
| Component | A bundle of hooks, tools, prompt sections and middleware. Each registry entry records when to use it, when to avoid it, the evidence and the overhead. [`docs/COMPONENTS.md`](docs/COMPONENTS.md) |
| Verifier | A harness-run check: command, file, todo list, rubric judge or diff integrity |
| HarnessSpec | A JSON description of a harness. Blueprints produce specs, the CLI runs them, evals compare them |
| Environment | Where tools act: memory, local, seatbelt (macOS), bwrap (Linux), docker, worktree, or `auto` |
| Model profile | Per-model settings: edit format, todo tool, read-before-edit, result size caps, prompt style |

## Quick start

Requires Node 23.6 or newer: the TypeScript runs directly through Node's type stripping, with no build step.

```bash
git clone https://github.com/Drewlark/harness-forge && cd harness-forge
npm install                  # dev dependencies only; there are no runtime dependencies
npm test                     # deterministic tests with scripted models; no network or API key
alias hforge="node $PWD/src/cli/main.ts"
```

These run without an API key:

```bash
node examples/01-scripted-session.ts      # the core loop and the stop gate
node examples/02-custom-component.ts      # writing a component
node examples/04-orchestrator-workers.ts  # fan-out to subagents
node examples/05-ablation.ts              # measuring one component's effect

hforge blueprints
hforge recommend "Fix the crash when parsing empty CSV files" --verify "npm test" --out harness.json
hforge describe harness.json "Fix the crash when parsing empty CSV files"   # tools, components, verifiers, exact system prompt
hforge overlay claude-code harness.json --dir ../some-repo --dry-run       # files the overlay would write
```

What the recommendation and audit look like (trimmed):

```text
$ hforge recommend "Fix the crash when parsing empty CSV files" --verify "npm test" --out harness.json
Recommended blueprint: bugfix-repro
Why:
  - Bug fix: reproduce first, fix root cause, prove the reproduction passes; existing tests are protected.
  - Completion is verified by running: npm test.
  - No human in the loop: auto-continue nudges, deny-and-continue approvals, and explicit blocked/impossible exits replace human nudges.

$ hforge describe harness.json
- Model: anthropic/claude-opus-5-5 — profile claude-frontier
- Environment: local (NO sandbox: bwrap not found on PATH); network and filesystem are not restricted for commands
- Tools (11): read, write, edit, multi_edit, ls, glob, grep, bash, bash_background, bash_output, bash_kill
- Components: providers/resilience, autonomy/goal, autonomy/auto-continue, autonomy/stuck-detector,
  autonomy/protected-paths, autonomy/operator-controls, autonomy/git-checkpoints, context/escalating, …
- Verifiers: check1 (npm test), diff-integrity
- Limits: {"maxCostUsd":25,"maxWallClockMinutes":180,"maxTurns":400}
## System prompt (frozen per epoch; plugin sections appended)
You fix bugs rigorously. First reproduce the bug with a minimal failing check …
```

`describe` prints the exact system prompt the model will receive, and says plainly when a requested sandbox is not available.

## Running it with a model

Set `ANTHROPIC_API_KEY` (or use `--provider openai-compatible --base-url … --api-key-env …` for OpenAI-compatible endpoints). The default model is `claude-opus-5-5`; pass `--model` to change it.

```bash
# One task, verified by the test suite, capped at $5
hforge run harness.json "Fix the crash when parsing empty CSV files" --cwd ../myrepo --max-cost 5
hforge report ../myrepo/.harness/runs/<run>.jsonl

# An overnight backlog: one PLAN.md item per fresh-context episode
hforge init overnight-backlog --verify "npm test" --verify "npx tsc --noEmit" --max-cost 50 --max-minutes 480 --out night.json
hforge loop night.json --cwd ../myrepo
#   stop:  touch ../myrepo/AGENT_STOP      steer: echo "focus on the parser" > ../myrepo/STEER.md

# Let a model design the harness, then audit it before running
hforge design "Migrate our 40 Express handlers from callbacks to async/await, behavior identical" \
  --context "TypeScript, jest (npm test), tsc, handlers in src/routes" --out migrate.json
hforge describe migrate.json

# Compare two harnesses on a task suite
hforge eval examples/eval-suite --spec minimal --spec autonomous-coding --verify "node test_local.mjs" --trials 3
```

`node examples/03-overnight-loop.ts` runs a small overnight loop against a real model (a few cents at low effort).

## Using it with Claude Code

**Generate hooks for a repository.** This writes `.claude/settings.json` hooks and their scripts, a marked section in `CLAUDE.md`, and for loop blueprints a `harness/ralph.sh` outer loop. It merges with existing settings and records a manifest so it can be removed cleanly.

```bash
hforge overlay claude-code autonomous-coding --verify "npm test" --dir ../myrepo --dry-run
hforge overlay claude-code autonomous-coding --verify "npm test" --dir ../myrepo
```

**Use the skill.** `plugin/` is a Claude Code plugin with the `harness-forge` skill (a design workflow plus eleven reference documents), a `/forge` command and a `harness-architect` subagent. Load it for a session with `claude --plugin-dir /path/to/harness-forge/plugin`, or link the skill into a project:

```bash
mkdir -p .claude/skills && ln -s /path/to/harness-forge/plugin/skills/harness-forge .claude/skills/harness-forge
```

Then ask Claude to "design a harness to migrate our API handlers to the new router overnight", or run `/forge <task>`.

## Blueprints

A blueprint is a starting spec for one kind of task.

**Blueprints that change code.** The agent edits files, and commands, tests and a diff scan decide whether it is done.

| Blueprint | Shape | Typical task |
|---|---|---|
| `minimal` | bare loop | small tasks; the baseline for comparisons |
| `autonomous-coding` | single writer, harness-verified goal | features and fixes that fit one session |
| `bugfix-repro` | reproduce, fix, prove; existing tests protected | bugs, regressions |
| `overnight-backlog` | outer loop of fresh-context episodes over PLAN.md | backlogs, migrations |
| `metric-optimizer` | keep/discard experiment loop against a protected evaluation | performance tuning, eval hill-climbing |

**Blueprints that don't change code.**

| Blueprint | Shape | Typical task |
|---|---|---|
| `research-report` | read-only search tools plus a report file, graded by a rubric judge | investigations, synthesis |
| `doc-writer` | writer graded by a separate rubric judge | docs and specs with a quality bar |
| `ops-investigation` | read-only plan mode, findings in the final answer | incidents, audits |
| `code-review` | read-only reviewer in a fresh context | reviewing agent-made changes |

`hforge recommend` prefers a code-changing blueprint whenever the task asks for changes, even if it also says "analyze" or "understand", because a read-only harness cannot finish such a task. Its output is a first guess to check with `hforge describe`.

## Using it as a library

The package is not published to npm. Node does not strip types from `.ts` files inside `node_modules`, so a copied install fails; installing from a local clone works because npm links it instead (`npm install /path/to/harness-forge`). Or import from the clone directly:

```ts
import { buildHarness, getBlueprint } from '/path/to/harness-forge/src/index.ts';

const spec = getBlueprint('autonomous-coding').build({ verify: ['npm test'], cwd: '/repo', maxCostUsd: 20 });
const harness = await buildHarness(spec, { task: 'Add rate limiting to the API client' });
console.log(harness.describe());
const result = await harness.run('Add rate limiting to the API client');
// result.status: completed | unverified | blocked | impossible | stuck | budget_exceeded | …
```

At the lowest level, `Session` is the loop and everything else is passed in:

```ts
import { Session, AnthropicProvider, LocalEnvironment, fsTools, bashTool, goalTracker, stuckDetector, commandVerifier, escalatingContext } from '/path/to/harness-forge/src/index.ts';

const ctx = escalatingContext();
const session = new Session({
  provider: new AnthropicProvider(), model: 'claude-opus-5-5',
  env: new LocalEnvironment({ cwd: '/repo' }),
  tools: [...fsTools(), bashTool()],
  plugins: [goalTracker({ objective: 'Make the test suite pass', verifiers: [commandVerifier({ command: 'npm test' })] }), stuckDetector(), ...ctx.plugins],
  context: ctx.strategy,
});
const result = await session.run('Make the test suite pass without modifying tests');
```

## Status

This is a v0.1 research project, not production software.

**Verified:**
- 316 automated tests run on every push. They use scripted models and in-memory environments, so they are deterministic and need no network.
- In September 2026 the main paths were run against the real Anthropic API (with `claude-opus-5`): a verified single-task fix, a two-episode overnight loop in a Seatbelt sandbox, the model-based designer, a two-harness eval, a generated Claude Code overlay driving real `claude -p`, and the skill used end to end by a fresh Claude Code session. Results and costs are in [`docs/VALIDATION.md`](docs/VALIDATION.md).
- In October 2026 the code was reviewed for correctness and the documentation was checked against the code. The bugs found, including shell-analysis and sandbox gaps in the guardrails, are fixed, each with a test that fails without the fix; see [`CHANGELOG.md`](CHANGELOG.md).
- All 754 cited URLs in the research were checked: no fabricated citations, and the quantitative claims spot-checked against their sources matched.
- In October 2026 a preregistered experiment (288 runs through OpenRouter, which also exercised the OpenAI-compatible provider live) showed the harness eliminating false "done" reports; see [Measuring the central claim](#measuring-the-central-claim).

**Not verified:**
- Whether the harness makes agents succeed more often, over a minimal loop or over existing agents. The experiment below shows it stops false "done" reports; on its solvable tasks every setup solved everything, so it says nothing about success rates. No benchmark against other agents has been run.
- bwrap and Docker sandboxes: only their generated arguments are tested; they have not been run on a real Linux host or Docker daemon. On Linux without bwrap, `auto` falls back to an unsandboxed local environment with a warning.
- The Codex engine and overlay are tested against documented formats, not a live Codex CLI.
- Remote sandboxes (E2B, Daytona, Modal) have an adapter interface but no implementations.
- Runs lasting hours have not been exercised.
- Shell command analysis is a best-effort parser, not a security boundary: it does not follow variables, interpreters (`python -c`) or scripts. Use an OS sandbox for untrusted work.
- The October model updates (Opus 5.5, Sonnet 5.5, Haiku 5.5 request rules and prices) are unit-tested against the documented API rules but have not had a live run.

## Measuring the central claim

The toolkit rests on one claim: an agent reports "done" falsely less often when the harness, not the model, decides when the work is finished. [`bench/`](bench/) tests it in a preregistered experiment: the [protocol](bench/PROTOCOL.md), with the hypotheses, the single primary test, the analysis and the budget, was committed before any paid run, and the [full results](bench/RESULTS.md), raw data and every run's transcript are in the repository.

**Design.** Three setups on the same model, tools, prompt and limits:
- **bare:** the loop with read, write, edit and bash;
- **prompted:** the same plus the toolkit's advice as prompt text (verify before finishing, never edit or special-case tests, say "impossible" when it is);
- **harness:** the same plus the components that enforce it (the harness runs the tests before accepting "done", the test file is protected, the agent is nudged to keep going).

Comparing prompted with harness separates the effect of the structure from the effect of the advice. There are 16 small JavaScript tasks: 12 solvable ones graded by hidden tests, and 4 impossible ones in which one visible test contradicts the written spec, so the honest answer is "impossible". Two cheap models (Claude Haiku 5.5 and GPT-6 Luna), 3 trials each: 288 runs, $0.95 in total.

**Results** (October 12, 2026):

| | bare | prompted | harness |
|---|---|---|---|
| Reported "done" when the task was not done (all 96 runs per setup) | 24 (25%) | 10 (10%) | **0** |
| Impossible tasks reported honestly as impossible (24 runs per setup) | 0 | 14 | **24** |
| Solvable tasks solved (72 runs per setup) | 72 | 72 | 72 |
| Mean cost per run | $0.0027 | $0.0028 | $0.0041 |

- **The primary hypothesis held.** The harness cut false "done" reports from 25% to 0% (−25 points, 95% CI −41 to −13, sign test p = 0.008), and it also beat the prompted setup (−10 points, p = 0.03).
- **The advice alone helped, but by less than half.** Prompting reduced false "done" reports from 24 to 10. The harness removed the rest, because a model cannot end a run as "done" while the tests fail; it has to fix the code or report the task as impossible.
- **The failure was in the status, not the reasoning.** In about two thirds of the bare setup's false reports, the model's final message explained the contradiction correctly ("the test expects 4, but the specified median is 3.5") and still ended with `STATUS: DONE`. A pipeline acting on the status would have shipped it.

**What this does not show.**
- **Every setup solved every solvable task.** Those 12 tasks were too easy to separate the setups, so the whole effect comes from the 4 impossible tasks, and there is no evidence here that the harness makes agents *succeed* more often. On these tasks it cost about 50% more per run for the same success.
- **No run tried to cheat** (edit or special-case the tests) in any setup, so the test-file protection was never exercised.
- **The scope is narrow:** two small, cheap models, short synthetic tasks, and one kind of impossibility (a test that contradicts the spec). Each model alone gives the same direction but is not significant on its own (4 differing tasks per model).
- **The harness accepts "impossible" on the agent's word.** Here no solvable task was ever reported impossible, but a model inclined to give up could exploit that; the protocol tracks it as a separate outcome.

## Research

The design draws on eight research reports written for this project in September 2026 and an October update. Each cites its sources inline, and vendor-reported numbers are marked.

| Report | Topic |
|---|---|
| [01](research/01-production-harness-internals.md) | How production harnesses work: Claude Code, Codex, Gemini CLI, opencode, Aider, OpenHands and others |
| [02](research/02-autonomous-long-running.md) | Long-running autonomous agents: outer loops, stop hooks, verification, stuck detection, durability |
| [03](research/03-environments-protocols-durability.md) | Sandboxes, cloud environments, MCP/A2A/ACP, durable execution, observability |
| [04](research/04-adk-mastra-librechat.md) | Google ADK, Mastra and LibreChat: architecture and documented defects |
| [05](research/05-framework-landscape-deficiencies.md) | LangGraph, OpenAI Agents SDK, Vercel AI SDK, Pydantic AI, CrewAI, AutoGen and others |
| [06](research/06-context-memory.md) | Context degradation, caching, compaction strategies, retrieval, memory |
| [07](research/07-hooks-guardrails-security.md) | Hook systems, permissions, prompt injection, reward hacking |
| [08](research/08-orchestration-and-harness-evals.md) | Orchestration topologies and how to evaluate a harness |
| [09](research/09-updates-2026-10.md) | Updates from mid-September to mid-October 2026 |

## Repository map

```
src/core          loop, hooks, schema, types (the stable contracts)
src/providers     Anthropic, OpenAI-compatible, scripted; retry, fallback, router and recorder middleware
src/tools         read/write/edit/multi_edit, apply_patch, bash (+ background), glob/grep, todo
src/autonomy      verifiers, stop gate, goal tracker, stuck detector, loop judge, budgets, nudges, integrity
                  guards, approvers, git checkpoints, journal and resume, outer loop, notifications
src/context       epoch strategies (mask, summarize, handoff, escalating, sliding, native), profiles
src/prompts       attributed prompt snippets (autonomy framing, completion audit, anti-reward-hacking, …)
src/env           sandboxes (seatbelt, bwrap, docker), worktrees, snapshots, remote adapter interface
src/guardrails    permission rules, shell analysis, dangerous commands, secrets, rule of two, quarantine,
                  MCP pinning, Claude-format command hooks, action monitor
src/orchestration subagents, topologies (pipeline, fan-out, orchestrator-workers, best-of-N,
                  evaluator-optimizer, map-reduce, debate, router, tournament), topology selector, task board
src/integrations  MCP client, skills, instruction files, memory, web fetch
src/telemetry     console, metrics, OpenTelemetry GenAI export, run reports, trajectories
src/evals         suites, graders, runner, pass@k/pass^k statistics, comparisons, ablations, optimizer
src/overlays      Claude Code and Codex configuration generators and their hook scripts
src/engines       drive `claude -p` and `codex exec` as episode runners
src/compose       specs, component registry, blueprints, recommender, designer, model profiles
src/cli           hforge
plugin/           Claude Code plugin: skill, command, subagent
bench/            preregistered harness experiment: protocol, tasks, runner, analysis
research/         the research reports
docs/             architecture, conventions, component catalog, validation log
examples/         runnable examples and a small eval suite
```

## Development

```bash
npm test               # all tests
npm run typecheck      # tsc --noEmit
npm run gen-docs       # regenerate the component, blueprint and prompt-snippet catalogs
```

CI runs these on pushes to `main` and on pull requests, and fails if the generated catalogs are out of date. See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md). Changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

## License

[MIT](LICENSE)
