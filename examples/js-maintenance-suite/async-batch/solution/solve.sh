cat > batch.mjs <<'JS'
export function processAll(items, worker, limit = Infinity) {
  if (limit !== Infinity && (!Number.isInteger(limit) || limit < 1)) throw new RangeError('limit must be an integer >= 1');
  return new Promise((resolve, reject) => {
    const results = new Array(items.length);
    let next = 0, done = 0, failed = false;
    if (!items.length) return resolve(results);
    const launch = () => {
      if (failed || next >= items.length) return;
      const i = next++;
      Promise.resolve().then(() => worker(items[i])).then((v) => {
        results[i] = v;
        if (++done === items.length) resolve(results); else launch();
      }, (e) => { failed = true; reject(e); });
    };
    for (let k = 0; k < Math.min(limit, items.length); k++) launch();
  });
}
JS
