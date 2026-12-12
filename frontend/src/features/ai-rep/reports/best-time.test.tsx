// @vitest-environment jsdom
// Phase 4 D1: the "Best time to call" card on the Results tab (off, not enough data, in use) and its CSV section.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyReport, sampleReport } from "./reports-fixture";

const api = vi.hoisted(() => ({ results: vi.fn(), settings: vi.fn(), saveSettings: vi.fn() }));
vi.mock("./reports-service", () => ({ reportsApi: api }));
vi.mock("./reports-csv", async (orig) => ({ ...(await orig<typeof import("./reports-csv")>()), downloadCsv: vi.fn() }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }) }));

import { ResultsTab } from "./ResultsTab";
import { buildResultsCsv } from "./reports-csv";

let root: Root;
let host: HTMLDivElement;
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={client}><MemoryRouter><ResultsTab /></MemoryRouter></QueryClientProvider>); });
  await flush();
}
const card = () => host.querySelector('[data-testid="results-best-time"]')?.textContent ?? "";

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Best time to call card", () => {
  it("in use: the best hour, its answer rate, the top hours and how retries were timed", async () => {
    api.results.mockResolvedValue(sampleReport());
    await mount();
    const t = card();
    expect(t).toContain("In use");
    expect(t).toContain("next try goes to 2pm (60% of 50 calls answered)");
    expect(t).toContain("64 of 50 needed");
    expect(t).toContain("10am");
    expect(t).toContain("46.7%");
    expect(t).toMatch(/Retries at the best hour5/);
    expect(t).toMatch(/Retries alternating2/);
  });

  it("on but not enough data: says how many answered calls are still needed", async () => {
    const r = sampleReport();
    r.bestTime = { ...r.bestTime!, ready: false, answeredCalls: 12, placedCalls: 30, topHours: [], retries: { bestHour: 0, alternate: 4 } };
    api.results.mockResolvedValue(r);
    await mount();
    expect(card()).toContain("Not enough data yet");
    expect(card()).toContain("12 of 50 needed");
    expect(card()).toContain("until there are 50 answered calls");
  });

  it("off: says where to switch it on", async () => {
    api.results.mockResolvedValue({ ...sampleReport(), bestTime: emptyReport().bestTime });
    await mount();
    expect(card()).toContain("Off");
    expect(card()).toContain("Switch on Best time to call in Settings");
  });

  it("an older server without the block: no card", async () => {
    api.results.mockResolvedValue({ ...sampleReport(), bestTime: undefined });
    await mount();
    expect(host.querySelector('[data-testid="results-best-time"]')).toBeNull();
  });
});

describe("CSV", () => {
  it("has a best time to call section", () => {
    const csv = buildResultsCsv(sampleReport());
    expect(csv).toContain("Best time to call (last 180 days, needs 50 answered calls)");
    expect(csv).toContain("yes,64,yes,14:00 60% of 50; 10:00 46.7% of 60,5,2");
  });
});
