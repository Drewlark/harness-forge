// mini-async 0.4.1 (vendored), converted to promises.

/** Calls iterator(item) for each item, one at a time. */
export async function eachSeries(items, iterator) {
  for (const item of items) await iterator(item);
}

/** Like eachSeries, but collects the results. */
export async function mapSeries(items, iterator) {
  const results = [];
  for (const item of items) results.push(await iterator(item));
  return results;
}

/** Runs tasks in order, passing each one's result to the next. */
export async function waterfall(tasks) {
  let value;
  for (const task of tasks) value = await task(value);
  return value;
}

/** Runs tasks in order and collects their results. */
export async function series(tasks) {
  return mapSeries(tasks, (task) => task());
}

/** Runs at most `limit` iterators at a time. Results keep the input order. */
export async function mapLimit(items, limit, iterator) {
  const list = Array.from(items);
  const results = new Array(list.length);
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const index = next++;
      results[index] = await iterator(list[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return results;
}
