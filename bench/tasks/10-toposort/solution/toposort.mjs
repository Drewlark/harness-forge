// Deterministic topological sort. See instruction for the spec.

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function order(deps) {
  const prereqs = new Map(); // node -> Set of prerequisites
  const dependents = new Map(); // node -> Set of dependents
  const ensure = (n) => {
    if (!prereqs.has(n)) {
      prereqs.set(n, new Set());
      dependents.set(n, new Set());
    }
  };

  for (const [node, list] of Object.entries(deps)) {
    if (!Array.isArray(list)) throw new TypeError(`prerequisites of ${node} must be an array`);
    ensure(node);
    for (const p of list) {
      ensure(p);
      prereqs.get(node).add(p);
      dependents.get(p).add(node);
    }
  }

  const remaining = new Map();
  for (const [n, set] of prereqs) remaining.set(n, set.size);

  const result = [];
  const done = new Set();
  let ready = [...remaining.keys()].filter((n) => remaining.get(n) === 0);
  while (ready.length > 0) {
    ready.sort(byString);
    const n = ready.shift();
    result.push(n);
    done.add(n);
    for (const d of dependents.get(n)) {
      const left = remaining.get(d) - 1;
      remaining.set(d, left);
      if (left === 0) ready.push(d);
    }
  }

  if (result.length === prereqs.size) return result;

  const leftover = [...prereqs.keys()].filter((n) => !done.has(n)).sort(byString);
  const walk = [];
  const seenAt = new Map();
  let cur = leftover[0];
  while (!seenAt.has(cur)) {
    seenAt.set(cur, walk.length);
    walk.push(cur);
    cur = [...prereqs.get(cur)].filter((p) => !done.has(p)).sort(byString)[0];
  }
  const loop = walk.slice(seenAt.get(cur));
  let start = 0;
  for (let i = 1; i < loop.length; i++) if (loop[i] < loop[start]) start = i;
  const rotated = [...loop.slice(start), ...loop.slice(0, start)];
  throw new Error(`cycle: ${[...rotated, rotated[0]].join(' -> ')}`);
}
