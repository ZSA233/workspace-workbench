/** Limit in-flight reads without holding faster readers at batch boundaries.
 * Results follow input order. Stop admitting work once a read fails. */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  read: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw RangeError('invalid_concurrency');
  const result = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    try {
      while (next < items.length) {
        const index = next++;
        result[index] = await read(items[index], index);
      }
    } catch (error) {
      next = items.length;
      throw error;
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return result;
}
