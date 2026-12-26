import { getDeals, type ProjectEntity } from "@/features/projects/services/projects-service";
import { loadAllPages } from "@/lib/load-all-pages";

export async function loadAllDeals(): Promise<ProjectEntity[]> {
  const { items, capped } = await loadAllPages<ProjectEntity>(
    (page, limit) => getDeals({ page, limit, sortBy: "updatedAt", sortOrder: "desc" }),
    { pageSize: 200, cap: 200_000 },
  );
  if (capped) throw new Error("Deal list exceeds the supported page count.");
  return items;
}
