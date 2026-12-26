import { Skeleton } from "@/components/ui/skeleton";

/** Outline of a page (title, summary cards, list) shown while its code is loading. */
export function PageSkeleton() {
  return (
    <div role="status" aria-live="polite" className="w-full p-6" data-testid="page-skeleton">
      <span className="sr-only">Loading page</span>
      <div aria-hidden="true">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-3 h-9 w-56 max-w-full" />
        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[0, 1, 2, 3].map((card) => <Skeleton key={card} className="h-24 rounded-card" />)}
        </div>
        <div className="mt-6 space-y-3">
          {[0, 1, 2, 3, 4].map((row) => <Skeleton key={row} className="h-14 rounded-card" />)}
        </div>
      </div>
    </div>
  );
}
