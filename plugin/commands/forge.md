---
description: Design and build the right agent harness for a task (profile → blueprint → components → verification → spec/overlay → pilot)
argument-hint: <task description> [--overlay claude-code|codex] [--run]
---

Use the harness-forge skill to design a harness for this task:

$ARGUMENTS

If the arguments include `--overlay claude-code` or `--overlay codex`, deliver the harness as that overlay. If they include `--run`, pilot it after the audit instead of only describing how to.

Follow the skill's workflow: profile the task (especially how completion is verified), choose the delivery mode (standalone spec, Claude Code/Codex overlay, or CLI-engine outer loop), run `hforge recommend` for a first-pass blueprint, customize components for the task's risks and horizon, write the spec (or generate the overlay), audit it with `hforge describe`, and pilot it on a small slice before any unattended launch. Report the harness shape, how "done" is verified, the safety envelope, and how to run/stop/steer it.
