# Conventions for harness-forge components

These rules keep the components (about 30 registered in the catalog, built from roughly 125 modules) consistent. Follow them for every new file.

## Language & runtime
- TypeScript executed directly by Node ≥23.6 (type stripping) — **erasable syntax only**: no `enum`, no `namespace`, no constructor parameter properties (`constructor(private x)`), no decorators. Use `as const` objects and union types instead of enums.
- ESM only. Relative imports **must include the `.ts` extension**. Type-only imports use `import type`.
- **No runtime dependencies.** Node built-ins and `fetch` only. Official provider SDKs (`@anthropic-ai/sdk`, `openai`) may be imported lazily via `await import()` inside provider code only. If a component would really benefit from a library, implement a small version or leave an adapter interface.
- Never use `__dirname`; use `import.meta.url` + `fileURLToPath` if needed.

## Structure
- Build on the contracts in `src/core/types.ts`. Components should not need changes to `src/core/*`; if one does, make the core change in its own pull request and explain why.
- Package behavior as a factory returning a `HarnessPlugin` (hooks + tools + systemSections + middleware + setup), a `Tool`, a `ModelMiddleware`, a `ContextStrategy`, an `Environment`, a `Verifier`, or a `PermissionResolver`. Factories take a single options object with documented defaults.
- Hooks: choose `tier` deliberately — `policy` (always runs, fails closed, deny wins), `transform` (default), `observer` (always runs, context only). Give every hook a `name` (`component:purpose`) and a sensible `priority` (policy 0–100, transforms 100–800, observers 800–999).
- Never edit the transcript. Add context via `addContext` or `session.steer()`; request epoch changes via `session.requestContextReset()`; stop via `stopSession` / `session.requestStop(reason, status)`.
- State: use `session.state` with namespaced keys (`component.key`).
- Emit notable decisions as `custom` events (`session.emit({type:'custom', name, data, ...})`) so journals and reports capture them.
- Keep modules focused (< ~600 lines). One concept per file.

## Documentation
- Every file starts with a doc comment: what it is, why it exists (cite evidence from `research/*.md` briefly — e.g. "OpenHands stuck detector thresholds 4/3/6"), and the key semantics/defaults.
- Tool descriptions are written for the model: what it does, when to use it, key constraints, and what errors mean.
- Errors returned to the model are actionable: say what went wrong and what to do next.

## Tests
- `node:test` + `node:assert/strict`, files in `test/<area>.test.ts`. Run with `node --test test/<file>.test.ts`.
- Use `ScriptedProvider` (`src/providers/scripted.ts`) and `MemoryEnvironment` (`src/env/memory.ts`) for deterministic tests. Real processes/git/sandbox-exec are fine in tests when available on macOS; guard platform-specific tests with `{ skip: process.platform !== 'darwin' }` etc. Use temp dirs under `os.tmpdir()` and clean up.
- No network and no API keys in tests.
- Typecheck with `npx tsc --noEmit` (whole project). The tree must typecheck cleanly.
