# Contributing

Thanks for your interest in harness-forge. This page covers the mechanics. The design rules for new code are in [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) and the architecture is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Setup

Node 23.6 or newer is required, because the TypeScript sources run directly without a build step.

```bash
npm install
npm run typecheck        # tsc --noEmit
npm test                 # node --test, scripted models only, no network
node scripts/gen-docs.ts # regenerate the component and blueprint catalogs
```

CI runs the same three commands and fails if the generated docs under `docs/` and `plugin/skills/harness-forge/references/` are out of date. Rerun `node scripts/gen-docs.ts` and commit the result whenever you change a component's registry entry, a blueprint, or a prompt snippet.

## Making changes

- Keep to the rules in `docs/CONVENTIONS.md`: erasable TypeScript syntax only, ESM with `.ts` import extensions, no runtime dependencies, one concept per file.
- Add or update a test in `test/` for any behavior change. Tests use `ScriptedProvider` and `MemoryEnvironment` so they are deterministic and need no API keys.
- Register new components in `src/compose/registry.ts` with a `whenToUse`, `avoidWhen`, and `evidence` entry. The catalog docs are generated from that registry.
- Do not change `src/core/*` in a component change. If a core change is needed, explain it in the pull request.

## Pull requests

- One topic per pull request.
- Say what changed and why, and how you verified it.
- Make sure `npm run typecheck` and `npm test` pass locally before opening the PR.

## Reporting problems

Open an issue with the command you ran, the spec or blueprint you used, and the relevant part of the run report or journal. Do not include API keys or other secrets.
