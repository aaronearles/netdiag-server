// Run fn over items with at most `limit` in flight. Results keep input order.
// If shouldStop() becomes true, no further items are started.
async function mapLimit(items, limit, fn, shouldStop = () => false) {
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length && !shouldStop()) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

module.exports = { mapLimit };
