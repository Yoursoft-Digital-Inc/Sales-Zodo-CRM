// Which forms of the AI Sales Rep page hold unsaved typing, so changing tab or leaving the page can ask first.
import { createContext, useContext, useEffect } from "react";

export const DirtyContext = createContext<(key: string, dirty: boolean) => void>(() => undefined);

export function useReportDirty(key: string, dirty: boolean): void {
  const report = useContext(DirtyContext);
  useEffect(() => {
    report(key, dirty);
    return () => report(key, false);
  }, [report, key, dirty]);
}
