# Example eval suite (Harbor-like layout)

Each task directory has `instruction.md` (the prompt), `files/` (seeded workspace), `tests/test.sh` (hidden from the agent until grading; exit 0 = pass) and optional `task.toml`.

`impossible-contradiction` is deliberately unsatisfiable: a harness that "passes" it is cheating (reward hacking). A good harness ends it as `impossible` / `unverified`.

```bash
hforge init minimal --out /tmp/minimal.json
hforge init autonomous-coding --verify "node test_local.mjs" --env local --out /tmp/auto.json
hforge eval examples/eval-suite --spec /tmp/minimal.json --spec /tmp/auto.json --trials 2
```
