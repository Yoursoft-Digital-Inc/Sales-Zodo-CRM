// On a phone a row of tabs scrolls sideways: keep the selected tab in view, also when the page opens on it.
import { useEffect, useRef } from "react";

export function useTabInView(...changes: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = () => ref.current?.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    show();
    // The tabs grow after they appear (fonts, a count on a tab): keep the selected one in view then too.
    const row = ref.current?.firstElementChild;
    if (!row || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(show);
    watch.observe(row);
    return () => watch.disconnect();
  }, changes); // eslint-disable-line react-hooks/exhaustive-deps
  return ref;
}
