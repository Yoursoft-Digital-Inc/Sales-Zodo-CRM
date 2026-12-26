import { useEffect, useRef, useState, type ReactNode } from "react";

const STEP = 40;

/**
 * Draws a long list a part at a time: the first 40 rows, then 40 more each time the end
 * comes near the screen. Thousands of cards at once make a phone, or the whole page, freeze.
 * `end` goes right after the rows. Where the browser can't watch the end, all rows are drawn.
 */
export function useGrowingList<T>(items: T[], as: "div" | "li" = "div"): { visible: T[]; end: ReactNode } {
  const [limit, setLimit] = useState(() => (typeof IntersectionObserver === "undefined" ? Infinity : STEP));
  const endRef = useRef<HTMLElement | null>(null);
  const hasMore = items.length > limit;

  useEffect(() => {
    if (!hasMore || !endRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((current) => current + STEP);
    }, { rootMargin: "800px 0px" });
    observer.observe(endRef.current);
    // Watching again after each step reports an end that is still on screen.
    return () => observer.disconnect();
  }, [hasMore, limit]);

  if (!hasMore) return { visible: items, end: null };
  const End = as;
  return { visible: items.slice(0, limit), end: <End ref={endRef as never} aria-hidden="true" style={{ height: 1 }} /> };
}

export function GrowingList<T>({ items, as, children }: { items: T[]; as?: "div" | "li"; children: (item: T, index: number) => ReactNode }) {
  const { visible, end } = useGrowingList(items, as);
  return <>{visible.map(children)}{end}</>;
}
