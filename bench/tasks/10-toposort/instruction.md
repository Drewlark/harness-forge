Implement `order(deps)` in `toposort.mjs`.

`deps` is a plain object mapping each node name (a string) to an array of its prerequisites. Return an array containing every node exactly once — the keys of `deps` and any name appearing only in a prerequisite array — with every prerequisite before the nodes that depend on it.

**Determinism.** Use Kahn's algorithm, always outputting the *smallest* node whose prerequisites have all been output. "Smallest" means default JavaScript string comparison (`<`): `"B" < "a"`, `"a10" < "a2"`. Example: `{a: ["z"], b: []}` → `["b", "z", "a"]`. Duplicate prerequisites count once.

**Validation.** A value in `deps` that is not an array throws `TypeError`. Do not mutate `deps`.

**Cycles.** If Kahn's algorithm ends with nodes left over, throw an `Error` describing one cycle, chosen like this:
1. Start at the smallest left-over node.
2. Repeatedly move to the smallest of the current node's left-over prerequisites, until reaching a node already visited on this walk.
3. The cycle is the walk from the first visit of that node onward, rotated to start at its smallest node.
4. The message is `"cycle: "` + the cycle's nodes joined with `" -> "`, repeating the first node at the end.

Examples: `{a: ["b"], b: ["c"], c: ["a"]}` → `"cycle: a -> b -> c -> a"`; `{a: ["a"]}` → `"cycle: a -> a"`; `{a: ["y"], y: ["x"], x: ["z"], z: ["y"]}` walks a, y, x, z, y and reports `"cycle: x -> z -> y -> x"`.

Run `node test.mjs` to check your work.
