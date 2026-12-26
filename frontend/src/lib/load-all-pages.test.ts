import { describe, expect, it, vi } from "vitest";
import { loadAllPages } from "./load-all-pages";

const source = (total: number) => {
  let open = 0;
  let mostOpen = 0;
  const fetchPage = vi.fn(async (page: number, limit: number) => {
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    await new Promise((resolve) => setTimeout(resolve, 1));
    open -= 1;
    const start = (page - 1) * limit;
    return Array.from({ length: Math.max(0, Math.min(limit, total - start)) }, (_, i) => start + i);
  });
  return { fetchPage, mostOpen: () => mostOpen };
};

describe("loadAllPages", () => {
  it("asks once when everything fits on the first page", async () => {
    const { fetchPage } = source(7);
    expect(await loadAllPages(fetchPage, { pageSize: 10 })).toEqual({ items: [0, 1, 2, 3, 4, 5, 6], capped: false });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("keeps the order, misses nothing and loads later pages together", async () => {
    const { fetchPage, mostOpen } = source(73);
    const { items, capped } = await loadAllPages(fetchPage, { pageSize: 10 });
    expect(items).toEqual(Array.from({ length: 73 }, (_, i) => i));
    expect(capped).toBe(false);
    expect(mostOpen()).toBe(4);
  });

  it("handles a list that ends exactly on a page", async () => {
    const { fetchPage } = source(20);
    expect((await loadAllPages(fetchPage, { pageSize: 10 })).items).toHaveLength(20);
  });

  it("stops at the cap and says so", async () => {
    const { fetchPage } = source(1000);
    const result = await loadAllPages(fetchPage, { pageSize: 10, cap: 35 });
    expect(result.items).toHaveLength(35);
    expect(result.capped).toBe(true);
    expect(fetchPage).toHaveBeenCalledTimes(4);
  });

  it("fails when a page fails, so the screen can offer a retry", async () => {
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 3) throw new Error("offline");
      return Array.from({ length: 10 }, () => page);
    });
    await expect(loadAllPages(fetchPage, { pageSize: 10 })).rejects.toThrow("offline");
  });
});
