/**
 * Codex outer loop — generated `harness/codex-loop.sh`: one fresh `codex exec` per iteration.
 *
 * Same Ralph+ shape as ../claude-code/ralph.ts (research/02 §P1, §P14–P15), adapted to Codex CLI
 * headless mode (research/01 §2.2): `codex exec --json` JSONL events (`thread.started`,
 * `turn.completed{usage}`, `item.*`), `-o/--output-last-message` for the final message, `-m` model,
 * `--sandbox` mode. Codex reports tokens, not dollars, so the loop caps cumulative tokens
 * (input + output from `turn.completed.usage`) instead of USD. Flags beyond those documented in
 * research are left to EXTRA_ARGS. codex is not installed on the authoring machine: the script is
 * built from documented shapes, not a live run.
 */
import { normalizeAutonomy, sq, type OverlaySpec } from '../spec.ts';
import { ralphDefaults } from '../claude-code/ralph.ts';

export function renderCodexLoop(spec: OverlaySpec): string {
  const r = ralphDefaults(spec.ralph ?? {});
  const n = normalizeAutonomy(spec);
  const c = spec.codex ?? {};
  const killFile = r.killFile ?? n.killSwitch?.file ?? 'AGENT_STOP';
  const promise = n.goal ? n.goal.promise ?? 'COMPLETE' : '';
  const checks = spec.verifiers.map((v) => `  run_check ${sq(v.name)} ${sq(v.command)} || ok=1`).join('\n');
  return `#!/usr/bin/env bash
# harness-forge outer loop for Codex CLI — overlay "${spec.name}" (generated; regenerate instead of editing).
# Fresh \`codex exec\` context per iteration, plan-file driven, verified and committed per iteration.
#   harness/codex-loop.sh     (env overrides: MAX_ITERATIONS, MAX_TOTAL_TOKENS, MODEL, SANDBOX, EXTRA_ARGS via script edit)
#   touch ${killFile}           stop after the current iteration
# Exit codes: 0 complete+verified, 3 kill file, 4 budget/wall clock, 5 circuit open, 6 max iterations.
set -uo pipefail
ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROMPT_FILE="\${PROMPT_FILE:-${r.promptFile}}"
PLAN_FILE="\${PLAN_FILE:-${r.planFile}}"
LOG_DIR="\${LOG_DIR:-${r.logDir}}"
MAX_ITERATIONS="\${MAX_ITERATIONS:-${r.maxIterations}}"
MAX_TOTAL_TOKENS="\${MAX_TOTAL_TOKENS:-20000000}"
MAX_HOURS="\${MAX_HOURS:-${r.maxHours}}"
ITER_TIMEOUT_MIN="\${ITER_TIMEOUT_MIN:-${r.iterationTimeoutMin}}"
MAX_CONSECUTIVE_FAILURES="\${MAX_CONSECUTIVE_FAILURES:-${r.maxConsecutiveFailures}}"
MODEL="\${MODEL:-${c.model ?? r.model}}"
SANDBOX="\${SANDBOX:-${c.sandboxMode ?? 'workspace-write'}}"
KILL_FILE="\${KILL_FILE:-${killFile}}"
COMMIT="\${COMMIT:-${r.commit ? 1 : 0}}"
VERIFY="\${VERIFY:-${r.verify && spec.verifiers.length ? 1 : 0}}"
PROMISE=${sq(promise)}
CODEX_BIN="\${CODEX_BIN:-codex}"
EXTRA_ARGS=(${r.extraArgs.map(sq).join(' ')})

mkdir -p "$LOG_DIR"
START=$(date +%s)
TOTAL_TOKENS=0
FAILS=0

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" | tee -a "$LOG_DIR/codex-loop.log"; }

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

# Prints: tokens<TAB>failed(0|1) from codex exec --json events.
events_summary() {
  node -e '
const fs = require("fs");
let tokens = 0, failed = 0;
for (const l of fs.readFileSync(process.argv[1], "utf8").split("\\n")) {
  if (!l.trim().startsWith("{")) continue;
  try {
    const j = JSON.parse(l);
    if (j.type === "turn.completed" && j.usage) tokens += (j.usage.input_tokens || 0) + (j.usage.output_tokens || 0);
    if (j.type === "turn.failed" || j.type === "error") failed = 1;
  } catch {}
}
console.log(tokens + "\\t" + failed);
' "$1"
}

for ((i = 1; i <= MAX_ITERATIONS; i++)); do
  if [ -e "$KILL_FILE" ]; then log "kill file $KILL_FILE present; stopping"; exit 3; fi
  if awk -v e="$(($(date +%s) - START))" -v h="$MAX_HOURS" 'BEGIN { exit !(e >= h * 3600) }'; then log "wall-clock budget of \${MAX_HOURS}h exhausted"; exit 4; fi
  if [ "$TOTAL_TOKENS" -ge "$MAX_TOTAL_TOKENS" ]; then log "token budget exhausted ($TOTAL_TOKENS)"; exit 4; fi
  if [ "$FAILS" -ge "$MAX_CONSECUTIVE_FAILURES" ]; then log "circuit open: $FAILS consecutive failed iterations"; exit 5; fi
  if [ -f "$PLAN_FILE" ] && ! grep -qE '^[[:space:]]*[-*] \\[ \\]' "$PLAN_FILE"; then
    if [ "$VERIFY" != 1 ] || verify "$LOG_DIR/final.verify.log"; then log "plan complete and verified"; exit 0; fi
    log "plan has no open items but verification fails; continuing"
  fi

  LOG="$LOG_DIR/codex-iter-$(printf '%03d' "$i")-$(date +%Y%m%d-%H%M%S).jsonl"
  ARGS=(exec --json --sandbox "$SANDBOX" -o "$LOG.last.txt")
  if [ -n "$MODEL" ]; then ARGS+=(-m "$MODEL"); fi
  log "iteration $i start (log $LOG)"
  "$CODEX_BIN" "\${ARGS[@]}" \${EXTRA_ARGS[@]+"\${EXTRA_ARGS[@]}"} -- "$(cat "$PROMPT_FILE")" </dev/null >"$LOG" 2>"$LOG.stderr" &
  PID=$!
  # watchdog: polls once a second so it exits on its own right after the iteration ends
  ( for ((w = 0; w < ITER_TIMEOUT_MIN * 60; w++)); do sleep 1; kill -0 "$PID" 2>/dev/null || exit 0; done
    echo "watchdog: iteration exceeded \${ITER_TIMEOUT_MIN}m" >>"$LOG.stderr"; kill -TERM "$PID" 2>/dev/null; sleep 15; kill -KILL "$PID" 2>/dev/null ) &
  WATCHDOG=$!
  wait "$PID"
  RC=$?
  wait "$WATCHDOG" 2>/dev/null

  IFS=$'\\t' read -r TOKENS TURN_FAILED <<<"$(events_summary "$LOG")"
  TOTAL_TOKENS=$((TOTAL_TOKENS + \${TOKENS:-0}))
  STATUS=unverified
  if [ "$VERIFY" = 1 ]; then
    if verify "$LOG.verify.log"; then STATUS=verified; rm -f harness/NEXT_FINDINGS.md; else
      STATUS=failed
      { echo "# Verification failures from iteration $i"; echo; tail -c 6000 "$LOG.verify.log"; } >harness/NEXT_FINDINGS.md
    fi
  elif [ "$RC" = 0 ] && [ "$TURN_FAILED" = 0 ]; then STATUS=completed; fi
  if [ "$STATUS" = verified ] || [ "$STATUS" = completed ]; then FAILS=0; else FAILS=$((FAILS + 1)); fi

  if [ "$COMMIT" = 1 ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git add -A && { git diff --cached --quiet || git commit -q --no-verify -m "codex-loop: iteration $i ($STATUS)"; }
  fi
  log "iteration $i end: rc=$RC tokens=$TOKENS total=$TOTAL_TOKENS status=$STATUS"
  if [ -n "$PROMISE" ] && [ -f "$LOG.last.txt" ] && grep -qF "<promise>$PROMISE</promise>" "$LOG.last.txt" && { [ "$STATUS" = verified ] || [ "$VERIFY" != 1 ]; }; then
    log "completion promise received and verified"; exit 0
  fi
done
log "max iterations ($MAX_ITERATIONS) reached"
exit 6
`;
}
