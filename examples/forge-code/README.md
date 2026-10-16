# forge-code

A terminal coding agent built entirely from harness-forge components. [`agent.ts`](agent.ts) is about 200 lines of wiring, and [`cli.ts`](cli.ts) is the REPL. Neither has a loop, tool, guard or context strategy of its own.

```bash
# Anthropic (ANTHROPIC_API_KEY)
node examples/forge-code/cli.ts

# any OpenAI-compatible server: Ollama, mlx_lm.server, vLLM, OpenRouter...
node examples/forge-code/cli.ts --base-url http://localhost:11434/v1 --model qwen3.5:4b --context-window 32768

# one-shot: edits allowed, the verify command must pass before it may finish, checkpoint commit at the end
node examples/forge-code/cli.ts -p "fix the failing test" --verify "npm test"
node examples/forge-code/cli.ts -p "..." --sandbox            # shell commands run unasked inside Seatbelt/bubblewrap
node examples/forge-code/cli.ts -p "..." --allow "Bash(npm run lint)" --allow "Bash(git diff *)"
node examples/forge-code/cli.ts --resume .harness/forge-code/<session>.jsonl
```

In the REPL you can use `/mode default|acceptEdits|plan`, `/todos`, `/cost`, `/compact`, `/clear` and `/exit`. Ctrl-C interrupts the current request and keeps the conversation.

## What it's made of

| Concern | Component |
|---|---|
| Loop, streaming, transcript repair | `Session` |
| Model | `AnthropicProvider` / `OpenAICompatibleProvider` |
| Tools | `fsTools`, `searchTools`, `bashTool`, `backgroundShellTools` |
| Planning | `planningPlugin` (`todo_write` + recitation) |
| Delegation | `subagentTool` with a read-only `explore` agent |
| Permissions | `permissionRules` (Claude Code rule syntax, modes), `dangerousCommandGuard`, `secretRedactor` |
| Project context | `instructionsPlugin` (AGENTS.md / CLAUDE.md), `skillsPlugin`, `mcpPlugin` (.mcp.json) |
| Long sessions | `escalatingContext` (mask → summarize → handoff), `contextAwareness` |
| Getting unstuck | `stuckDetector`, `emptyTurnGuard` |
| Finishing honestly | `stopGate` + `commandVerifier` (`--verify`) |
| Spend | `budgetGovernor` (`--max-cost`) |
| Isolation | `bestLocalEnvironment` (`--sandbox`) |
| Durability | `jsonlJournal` / `resumeInput`, `gitCheckpoints` |
| Display | `consoleSink` |

Every row except the loop and tools sits behind a flag in `Components`, so `forgeCode({ components: { stuck: false } })` builds the same agent without that component. That makes ablations a one-line change.

## What building it found

Writing a real application on top of the library exposed bugs that its unit tests didn't catch. All are fixed, with regression tests:

- **Follow-ups in one session.** Calling `Session.run()` again re-ran plugin `setup()`, and `maxTurns` counted across the whole conversation, so a long chat eventually stopped acting. `abort()` (Ctrl-C) ended the session permanently instead of only interrupting the current request.
- **Quoted permission rules never matched.** Commands are compared after shell parsing removes their quotes, so a rule like `Bash(node -e "...")` or `Bash(git commit -m "wip")` couldn't match anything.
- **Harness-internal tools needed approval.** `todo_write` triggered an approval prompt in every mode, even plan mode.
- **Checkpoints committed the harness's own files.** `gitCheckpoints` committed `.harness/`, which holds journals and spilled tool output, into the user's history.
- **`emptyTurnGuard` didn't fit a chat.** It treated any reply under 5 characters as empty (in a chat, `3` is an answer), and a long conversation used up its nudge allowance.
- **Wiring mistakes in forge-code itself.**
  - It mapped one-shot runs to the `autonomous` permission mode with a deny-everything approver, so a local model spent 30 turns being refused edits.
  - Its first REPL used `readline.question()`, which drops lines that arrive while no question is pending.

## Tested with

- **Offline:** `test/forge-code.test.ts` runs a scripted model. It covers project context reaching the prompt, edits under `acceptEdits`, approval and denial, dangerous commands blocked even when `Bash` is allowed, the verify gate, checkpoints that leave out `.harness/`, and the ablation flags.
- **Live, `qwen3.5:4b` via Ollama on an M-series Mac mini:**
  - It fixed a lexicographic-sort bug in a `median` function, passed the `--verify` gate and checkpointed only the fix. This worked both without a sandbox (17 turns) and under `--sandbox` (Seatbelt, 12 turns, no denials).
  - A piped multi-turn REPL session covered follow-up questions, an approval prompt and the slash commands.
