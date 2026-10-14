/**
 * Ralph outer loop for Claude Code — generated `harness/ralph.sh`, `harness/PROMPT.md` and plan template.
 *
 * Canonical Ralph is `while :; do cat PROMPT.md | claude -p; done` (research/02 §P1): a fresh
 * context per iteration, rebuilt from files on disk. The generated script adds what plain Ralph
 * lacks (research/02 §P3, §P14–P15, §6.4 defaults; src/autonomy/outer-loop.ts):
 *  - `claude -p --output-format stream-json --verbose` with one JSONL log per iteration;
 *  - `--max-budget-usd` per iteration (capped by the remaining total), cumulative
 *    `total_cost_usd` accounting from the `result` event, a wall-clock cap, and an iteration
 *    watchdog (macOS has no `timeout(1)`, so a background sleeper kills overruns);
 *  - the kill file (also enforced in-session by kill-switch.mjs);
 *  - harness-run verification after every iteration, `NEXT_FINDINGS.md` feedback for the next
 *    fresh context (CwC pattern), git commit per iteration (verified / wip), and a
 *    consecutive-failure circuit breaker (ralph-orchestrator default 5);
 *  - completion = plan has no unchecked items AND verification passes (the agent's own claim is
 *    never enough), or a `<promise>` token in the final result AND verification passes.
 * Written for bash 3.2 (macOS default): no associative arrays, guarded empty arrays under `set -u`.
 */
import type { OverlaySpec, RalphSpec } from '../spec.ts';
import { normalizeAutonomy, sq } from '../spec.ts';

export function ralphDefaults(r: RalphSpec) {
  return {
    promptFile: r.promptFile ?? 'harness/PROMPT.md',
    planFile: r.planFile ?? 'IMPLEMENTATION_PLAN.md',
    logDir: r.logDir ?? 'harness/logs',
    maxIterations: r.maxIterations ?? 50,
    maxBudgetUsdPerIteration: r.maxBudgetUsdPerIteration ?? 5,
    maxTotalUsd: r.maxTotalUsd ?? 50,
    maxHours: r.maxHours ?? 8,
    killFile: r.killFile,
    iterationTimeoutMin: r.iterationTimeoutMin ?? 45,
    maxConsecutiveFailures: r.maxConsecutiveFailures ?? 5,
    // CLI --permission-mode spells the default mode "manual".
    permissionMode: r.permissionMode === 'default' ? 'manual' : r.permissionMode ?? 'acceptEdits',
    model: r.model ?? '',
    commit: r.commit ?? true,
    verify: r.verify ?? true,
    extraArgs: r.extraArgs ?? [],
  };
}

/** Consecutive Stop-hook blocks the overlay may legitimately need (Claude Code caps at 8 by default). */
export function requiredStopBlockCap(spec: OverlaySpec): number {
  const n = normalizeAutonomy(spec);
  const nudges = n.autoContinue ? n.autoContinue.maxNudges ?? 5 : 0;
  const gate = n.stopGate ? n.maxStopBlocks : 0;
  const goal = n.goal ? n.goal.maxContinuations ?? 30 : 0;
  return Math.max(gate, goal) + nudges + 2;
}

export function renderRalphScript(spec: OverlaySpec): string {
  const r = ralphDefaults(spec.ralph ?? {});
  const n = normalizeAutonomy(spec);
  const promise = n.goal ? n.goal.promise ?? 'COMPLETE' : '';
  const cap = requiredStopBlockCap(spec);
  const killFile = r.killFile ?? n.killSwitch?.file ?? 'AGENT_STOP';
  const checks = spec.verifiers.map((v) => `  run_check ${sq(v.name)} ${sq(v.command)} || ok=1`).join('\n');
  const extra = r.extraArgs.map(sq).join(' ');
  return `#!/usr/bin/env bash
# harness-forge Ralph loop for Claude Code — overlay "${spec.name}" (generated; regenerate instead of editing).
# Fresh \`claude -p\` context per iteration, plan-file driven, verified and committed per iteration.
#
#   harness/ralph.sh                      run (env overrides: MAX_ITERATIONS, MAX_TOTAL_USD, MODEL, ...)
#   touch ${killFile}                      stop after the current iteration (tool calls are denied meanwhile)
#   echo "focus on X" > STEER.md          steer the running iteration
#   tail -f ${r.logDir}/ralph.log         watch progress
#
# Exit codes: 0 complete+verified, 3 kill file, 4 budget/wall clock, 5 circuit open, 6 max iterations.
set -uo pipefail
ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROMPT_FILE="\${PROMPT_FILE:-${r.promptFile}}"
PLAN_FILE="\${PLAN_FILE:-${r.planFile}}"
LOG_DIR="\${LOG_DIR:-${r.logDir}}"
MAX_ITERATIONS="\${MAX_ITERATIONS:-${r.maxIterations}}"
MAX_BUDGET_PER_ITER="\${MAX_BUDGET_PER_ITER:-${r.maxBudgetUsdPerIteration}}"
MAX_TOTAL_USD="\${MAX_TOTAL_USD:-${r.maxTotalUsd}}"
MAX_HOURS="\${MAX_HOURS:-${r.maxHours}}"
ITER_TIMEOUT_MIN="\${ITER_TIMEOUT_MIN:-${r.iterationTimeoutMin}}"
MAX_CONSECUTIVE_FAILURES="\${MAX_CONSECUTIVE_FAILURES:-${r.maxConsecutiveFailures}}"
MODEL="\${MODEL:-${r.model}}"
PERMISSION_MODE="\${PERMISSION_MODE:-${r.permissionMode}}"
KILL_FILE="\${KILL_FILE:-${killFile}}"
COMMIT="\${COMMIT:-${r.commit ? 1 : 0}}"
VERIFY="\${VERIFY:-${r.verify && spec.verifiers.length ? 1 : 0}}"
PROMISE=${sq(promise)}
CLAUDE_BIN="\${CLAUDE_BIN:-claude}"
# Stop hooks may block more than Claude Code's default cap of 8 consecutive times.
export CLAUDE_CODE_STOP_HOOK_BLOCK_CAP="\${CLAUDE_CODE_STOP_HOOK_BLOCK_CAP:-${Math.max(8, cap)}}"
# Retry 429/529 with backoff instead of failing the iteration (research/02 §P14).
export CLAUDE_CODE_RETRY_WATCHDOG="\${CLAUDE_CODE_RETRY_WATCHDOG:-1}"
EXTRA_ARGS=(${extra})

mkdir -p "$LOG_DIR"
START=$(date +%s)
TOTAL_USD=0
FAILS=0

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" | tee -a "$LOG_DIR/ralph.log"; }

run_check() {
  local name="$1" cmd="$2"
  echo "### $name: $cmd" >>"$VLOG"
  if bash -c "$cmd" >>"$VLOG" 2>&1; then log "  verify PASS $name"; return 0; fi
  log "  verify FAIL $name"
  return 1
}

verify() {
  VLOG="$1"
  : >"$VLOG"
  local ok=0
${checks || '  :'}
  return $ok
}

# Prints: subtype<TAB>total_cost_usd<TAB>is_error<TAB>num_turns<TAB>promise(0|1) from the last stream-json result event.
result_summary() {
  node -e '
const fs = require("fs");
let r = null;
for (const l of fs.readFileSync(process.argv[1], "utf8").split("\\n")) {
  if (!l.includes("\\"result\\"")) continue;
  try { const j = JSON.parse(l); if (j.type === "result") r = j; } catch {}
}
if (!r) { console.log(["none", 0, true, 0, 0].join("\\t")); process.exit(0); }
const p = process.argv[2];
const promised = p && typeof r.result === "string" && r.result.includes("<promise>" + p + "</promise>") ? 1 : 0;
console.log([r.subtype, r.total_cost_usd || 0, r.is_error, r.num_turns || 0, promised].join("\\t"));
' "$1" "$PROMISE"
}

for ((i = 1; i <= MAX_ITERATIONS; i++)); do
  if [ -e "$KILL_FILE" ]; then log "kill file $KILL_FILE present; stopping"; exit 3; fi
  if awk -v e="$(($(date +%s) - START))" -v h="$MAX_HOURS" 'BEGIN { exit !(e >= h * 3600) }'; then log "wall-clock budget of \${MAX_HOURS}h exhausted"; exit 4; fi
  if awk -v t="$TOTAL_USD" -v m="$MAX_TOTAL_USD" 'BEGIN { exit !(t >= m) }'; then log "cost budget exhausted (\\$$TOTAL_USD >= \\$$MAX_TOTAL_USD)"; exit 4; fi
  if [ "$FAILS" -ge "$MAX_CONSECUTIVE_FAILURES" ]; then log "circuit open: $FAILS consecutive failed iterations"; exit 5; fi
  if [ -f "$PLAN_FILE" ] && ! grep -qE '^[[:space:]]*[-*] \\[ \\]' "$PLAN_FILE"; then
    if [ "$VERIFY" != 1 ] || verify "$LOG_DIR/final.verify.log"; then log "plan complete and verified"; exit 0; fi
    log "plan has no open items but verification fails; continuing"
  fi

  STAMP=$(date +%Y%m%d-%H%M%S)
  LOG="$LOG_DIR/iter-$(printf '%03d' "$i")-$STAMP.jsonl"
  BUDGET=$(awk -v t="$TOTAL_USD" -v m="$MAX_TOTAL_USD" -v p="$MAX_BUDGET_PER_ITER" 'BEGIN { r = m - t; if (r < p) p = r; printf "%.2f", p }')
  # Less than a cent left rounds to 0.00, which is no usable budget for an iteration.
  if [ "$BUDGET" = 0.00 ]; then log "cost budget exhausted (\\$$TOTAL_USD of \\$$MAX_TOTAL_USD spent)"; exit 4; fi
  ARGS=(-p --output-format stream-json --verbose --permission-mode "$PERMISSION_MODE" --max-budget-usd "$BUDGET")
  if [ -n "$MODEL" ]; then ARGS+=(--model "$MODEL"); fi
  log "iteration $i start (budget \\$$BUDGET, log $LOG)"

  "$CLAUDE_BIN" "\${ARGS[@]}" \${EXTRA_ARGS[@]+"\${EXTRA_ARGS[@]}"} <"$PROMPT_FILE" >"$LOG" 2>"$LOG.stderr" &
  PID=$!
  # watchdog: polls once a second so it exits on its own right after the iteration ends
  ( for ((w = 0; w < ITER_TIMEOUT_MIN * 60; w++)); do sleep 1; kill -0 "$PID" 2>/dev/null || exit 0; done
    echo "watchdog: iteration exceeded \${ITER_TIMEOUT_MIN}m" >>"$LOG.stderr"; kill -TERM "$PID" 2>/dev/null; sleep 15; kill -KILL "$PID" 2>/dev/null ) &
  WATCHDOG=$!
  wait "$PID"
  RC=$?
  wait "$WATCHDOG" 2>/dev/null

  IFS=$'\\t' read -r SUBTYPE COST IS_ERROR TURNS PROMISED <<<"$(result_summary "$LOG")"
  TOTAL_USD=$(awk -v t="$TOTAL_USD" -v c="\${COST:-0}" 'BEGIN { printf "%.4f", t + c }')

  STATUS=unverified
  if [ "$VERIFY" = 1 ]; then
    if verify "$LOG.verify.log"; then STATUS=verified; rm -f harness/NEXT_FINDINGS.md; else
      STATUS=failed
      { echo "# Verification failures from iteration $i"; echo; tail -c 6000 "$LOG.verify.log"; } >harness/NEXT_FINDINGS.md
    fi
  elif [ "$SUBTYPE" = success ]; then STATUS=completed; fi
  if [ "$STATUS" = verified ] || [ "$STATUS" = completed ]; then FAILS=0; else FAILS=$((FAILS + 1)); fi

  if [ "$COMMIT" = 1 ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git add -A && { git diff --cached --quiet || git commit -q --no-verify -m "ralph: iteration $i ($STATUS)"; }
  fi
  log "iteration $i end: rc=$RC result=$SUBTYPE turns=$TURNS cost=\\$$COST total=\\$$TOTAL_USD status=$STATUS"

  if [ -n "$PROMISE" ] && [ "$PROMISED" = 1 ] && { [ "$STATUS" = verified ] || [ "$VERIFY" != 1 ]; }; then
    log "completion promise received and verified"; exit 0
  fi
done
log "max iterations ($MAX_ITERATIONS) reached"
exit 6
`;
}

export function renderEpisodePrompt(spec: OverlaySpec): string {
  const r = ralphDefaults(spec.ralph ?? {});
  const n = normalizeAutonomy(spec);
  const checks = spec.verifiers.length ? spec.verifiers.map((v) => `\`${v.command}\``).join(', ') : 'the relevant tests, type checks and build';
  return [
    `# Episode prompt — ${spec.name}`,
    '',
    spec.objective ? `<objective>\n${spec.objective}\n</objective>\n` : '',
    'You are one episode of a long-running autonomous effort. Your context starts empty; everything you need is on disk.',
    '',
    `1. Orient: read CLAUDE.md, ${r.planFile} and \`git log --oneline -15\`. If harness/NEXT_FINDINGS.md exists, read it first: it lists the verification failures of the previous iteration. Run the fast checks to confirm you start from a working state.`,
    `2. Pick the single most important unfinished item (\`- [ ]\`) from ${r.planFile} and do only that (plus anything strictly required for it).`,
    '3. Implement it fully — no placeholders, stubs, or TODOs presented as done. Search before assuming something isn\'t implemented.',
    `4. Verify: run ${checks} and make them pass without weakening any checks.`,
    `5. Update ${r.planFile} (mark the item \`- [x]\`, add newly discovered tasks, record learnings briefly) and finish with a short summary.`,
    n.goal ? `\nWhen the whole objective is complete and verified, end your final message with <promise>${n.goal.promise ?? 'COMPLETE'}</promise>. Only output it when it is TRUE.` : '',
  ]
    .filter((x) => x !== '')
    .join('\n')
    .concat('\n');
}

export function renderPlanTemplate(spec: OverlaySpec): string {
  return `# Implementation plan — ${spec.name}

${spec.objective ? `Objective: ${spec.objective}\n\n` : ''}One item per iteration. \`- [ ]\` open, \`- [x]\` done, \`- [~]\` parked (add a note).

- [ ] Study the objective, specs and code; replace this item with a prioritized checklist of concrete tasks, each small enough for one session
`;
}
