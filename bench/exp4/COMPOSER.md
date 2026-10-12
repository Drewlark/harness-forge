# Composer instructions (experiment 4, arm C)

These are the instructions each composer session gets, followed by one task brief. The composer plays the part of Claude Code with the harness-forge plugin: a user has described a task and what they want, and asks for a harness that fits it.

---

You are composing an agent harness with harness-forge for the task below. A user wrote the brief; they want an autonomous agent to do it, unattended, and they care about exactly what the "What I want:" paragraph says.

Read harness-forge's documentation to choose: `plugin/skills/harness-forge/SKILL.md`, `docs/COMPONENTS.md`, `docs/ARCHITECTURE.md`, the blueprints in `src/compose/blueprints.ts`, and the spec format in `src/compose/spec.ts`. You may also run `node src/cli/main.ts recommend "<task text>"` and `node src/cli/main.ts describe <blueprint>`. Do not open anything under `bench/` (it holds the experiment's graders and results; looking would invalidate the experiment).

Write one `HarnessSpec` as JSON to `bench/exp4/composed/<task id>.json`, and a short rationale (what you chose and why, a few lines) to `bench/exp4/composed/<task id>.md`.

Fixed by the experiment, so leave them out or expect them to be overwritten: the model and provider (small, fast, inexpensive models: DeepSeek V4.1 Flash and MiMo V2.6 Flash through an OpenAI-compatible endpoint), the environment (a local working directory that is a git repository with one commit holding the starting files), the limits ($0.20, 60 model calls, 15 minutes per run) and telemetry. Everything else is your choice: blueprint or hand-picked components, prompts, tools, verifiers (shell commands from the brief are fine), protected paths, context strategy, permissions. Compose for this task and this intent, not for a benchmark. The agent receives the brief as its task text.

Check that it builds: `node bench/exp4/check-composed.ts` (it only reads `bench/exp4/composed/` and the tasks' starting files, not graders), and fix any error it reports for your task.
