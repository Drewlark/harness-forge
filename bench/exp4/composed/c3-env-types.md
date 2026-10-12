# c3-env-types: rationale

**Shape:** the bugfix-repro core: a single writer with `autonomy/goal` (harness-verified, completion audit), stuck detection and resilience. I dropped its "write a repro test file" instruction because the brief forbids adding files. The agent reproduces with `node -e` one-liners instead.

**Done is proven by four verifiers wired into the goal.** `node tests/run.mjs`. An inline acceptance check written from the brief: `planFromEnv({APP_PORT:'8080',APP_DEBUG:'false'})` gives 8081 and `'info'`, trimmed numbers work, every truthy and falsy spelling behaves correctly, the invalid numbers and booleans from the brief plus hex, exponent and sign throw an Error naming the variable, and `APP_NAME='007'` stays a string. The check runs as `node -e`, so it leaves nothing in the repo, and if the expected exports are missing it skips rather than trapping the agent. `only-env-changed` lists tracked and untracked changes against the root commit and allows only src/env.mjs. `diff-integrity` is the last of the four. I tested the acceptance check against a mock fixed and a mock buggy repo.

**Structure over prompts:** `protected-paths` denies writes to root files, `tests/**`, `src/config.mjs` and `src/server.mjs` from both file tools and shell writes. Permission rules deny git commit, reset, stash, clean, rebase and push. Impossible is disabled because the fix is feasible within src/env.mjs.

**Left out:** auto-continue (it writes DECISIONS.md, which would be an added file), git-checkpoints, judges and subagents. The context strategy is `mask`.
