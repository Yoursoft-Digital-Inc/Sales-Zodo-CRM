/** How many pages are requested at the same time once the first page came back full. */
export const PARALLEL_PAGES = 4;

/**
 * Reads every page of a list. The first page is read alone (most lists fit in it);
 * a longer list continues several pages at a time instead of one after another.
 * Stops at a short page (the last one) or once `cap` records are loaded.
 */
export async function loadAllPages<T>(
  fetchPage: (page: number, limit: number) => Promise<T[]>,
  { pageSize, cap = Infinity }: { pageSize: number; cap?: number },
): Promise<{ items: T[]; capped: boolean }> {
  const items = [...(await fetchPage(1, pageSize))];
  if (items.length < pageSize) return { items, capped: false };

  for (let next = 2; items.length < cap; next += PARALLEL_PAGES) {
    const missing = Math.ceil((cap - items.length) / pageSize);
    const count = Math.min(PARALLEL_PAGES, missing);
    const batches = await Promise.all(Array.from({ length: count }, (_, i) => fetchPage(next + i, pageSize)));
    for (const batch of batches) {
      items.push(...batch);
      if (batch.length < pageSize) return { items: items.slice(0, cap), capped: false };
    }
  }
  return { items: items.slice(0, cap), capped: true };
}
