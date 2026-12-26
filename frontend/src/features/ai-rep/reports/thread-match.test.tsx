// @vitest-environment jsdom
// Phase 4 D3: the "Recognise replies from other addresses" card on the Results tab (on, off, an older server) and its CSV section.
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
const card = () => host.querySelector('[data-testid="results-thread-match"]')?.textContent ?? "";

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

describe("Replies matched by thread card", () => {
  it("on: email replies, those linked by thread with their share, and the leads", async () => {
    api.results.mockResolvedValue(sampleReport());
    await mount();
    const t = card();
    expect(t).toContain("On");
    expect(t).toContain("linked to its lead by the email thread");
    expect(t).toMatch(/Email replies25/);
    expect(t).toMatch(/Linked by thread3/);
    expect(t).toContain("12% of email replies");
    expect(t).toMatch(/Leads linked by thread2/);
  });

  it("off: says where to switch it on, and shows zeros (not a guess)", async () => {
    api.results.mockResolvedValue({ ...sampleReport(), threadMatch: emptyReport().threadMatch });
    await mount();
    expect(card()).toContain("Off");
    expect(card()).toContain("Switch on Recognise replies from other addresses in Settings");
    expect(card()).toMatch(/Linked by thread0/);
  });

  it("an older server without the block: no card", async () => {
    api.results.mockResolvedValue({ ...sampleReport(), threadMatch: undefined });
    await mount();
    expect(host.querySelector('[data-testid="results-thread-match"]')).toBeNull();
  });
});

describe("CSV", () => {
  it("has a reply matching by thread section", () => {
    const csv = buildResultsCsv(sampleReport());
    expect(csv).toContain("Reply matching by thread (email replies in the period)");
    expect(csv).toContain("Switched on,Email replies,Linked by thread from another address,Leads linked by thread");
    expect(csv).toContain("yes,25,3,2");
  });
});
