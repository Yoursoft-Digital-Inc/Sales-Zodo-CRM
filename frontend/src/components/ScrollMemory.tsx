import { useEffect, useLayoutEffect } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

const KEEP_ENTRIES = 50;
/** Lists load after the page opens, so keep trying until they are long enough. */
const RESTORE_FOR_MS = 4_000;
/** Cards above can still grow after the place is reached, so hold it this long. */
const HOLD_FOR_MS = 600;

const STORAGE_KEY = "zodo-scroll-positions";

function readStored(): Array<[string, number]> {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

const positions = new Map<string, number>(readStored());
let lastPath: string | null = null;

function remember(key: string, top: number) {
  positions.delete(key);
  positions.set(key, top);
  if (positions.size > KEEP_ENTRIES) positions.delete(positions.keys().next().value as string);
}

/**
 * Back and Forward return to where you were on the page; opening another page starts
 * at the top. Changes within one page (filters, tabs, an open record) don't move it.
 */
export function ScrollMemory() {
  const { key, pathname, hash } = useLocation();
  const action = useNavigationType();

  useLayoutEffect(() => {
    if (!("scrollRestoration" in window.history)) return;
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => { window.history.scrollRestoration = previous; };
  }, []);

  useLayoutEffect(() => {
    const samePage = lastPath === pathname;
    lastPath = pathname;
    const jump = (top: number) => window.scrollTo({ top, left: 0, behavior: "instant" });
    const target = action === "POP" ? positions.get(key) : undefined;

    let frame = 0;
    let stopRestoring = () => {};
    let restoring = false;

    if (target) {
      restoring = true;
      const startedAt = Date.now();
      let reachedAt = 0;
      const step = () => {
        const now = Date.now();
        if (Math.abs(window.scrollY - target) >= 2) {
          jump(target);
          reachedAt = 0;
        }
        if (!reachedAt && Math.abs(window.scrollY - target) < 2) reachedAt = now;
        if ((reachedAt && now - reachedAt > HOLD_FOR_MS) || now - startedAt > RESTORE_FOR_MS) stopRestoring();
        else frame = window.requestAnimationFrame(step);
      };
      const events = ["wheel", "touchstart", "keydown", "mousedown"] as const;
      stopRestoring = () => {
        restoring = false;
        window.cancelAnimationFrame(frame);
        events.forEach((name) => window.removeEventListener(name, stopRestoring));
      };
      // The moment someone scrolls or clicks, they are in charge.
      events.forEach((name) => window.addEventListener(name, stopRestoring, { passive: true }));
      step();
    } else if (!samePage && !hash) {
      jump(0);
    }

    const save = () => { if (!restoring) remember(key, window.scrollY); };
    window.addEventListener("scroll", save, { passive: true });
    return () => {
      window.removeEventListener("scroll", save);
      stopRestoring();
    };
    // `action` belongs to `key`; it never changes without it.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reloading the tab keeps the place too.
  useEffect(() => {
    const store = () => {
      try {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...positions]));
      } catch { /* storage is full or blocked: only a reload loses the place */ }
    };
    window.addEventListener("pagehide", store);
    return () => {
      window.removeEventListener("pagehide", store);
      lastPath = null;
    };
  }, []);
  return null;
}
