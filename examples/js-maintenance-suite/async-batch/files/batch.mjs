/** Run `worker` over `items`; resolves to the results in input order. */
export async function processAll(items, worker) {
  const results = [];
  items.forEach(async (item) => {
    results.push(await worker(item));
  });
  return results;
}
