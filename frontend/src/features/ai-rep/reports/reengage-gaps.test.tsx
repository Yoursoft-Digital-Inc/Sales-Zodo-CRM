// @vitest-environment jsdom
// Phase 4 D4 and D5 on Results: the two cards and their CSV rows.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleReport } from "./reports-fixture";
import { buildResultsCsv } from "./reports-csv";
import type { ResultsReport } from "./reports-service";

const api = vi.hoisted(() => ({ results: vi.fn(), settings: vi.fn(), saveSettings: vi.fn() }));
vi.mock("./reports-service", () => ({ reportsApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }) }));

import { ResultsTab } from "./ResultsTab";

const reengage = { enabled: true, reengaged: 7, firstEmails: 6, replied: 2, interested: 1, meetings: 1, waiting: 9 };
const gaps = { enabled: true, measured: true, handovers: 5, questions: 2, leads: 4, openNow: 1, answered: 1, top: [{ id: "g1", question: "=HYPERLINK(\"x\")", timesAsked: 4, leadCount: 3, status: "OPEN" as const }] };
const unmeasured = { enabled: false, measured: false, handovers: null, questions: null, leads: null, openNow: null, answered: null, top: [] };

let root: Root;
let host: HTMLDivElement;
async function render(report: ResultsReport) {
  api.results.mockResolvedValue(report);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ResultsTab /></MemoryRouter></QueryClientProvider>));
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const card = (id: string) => document.body.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  api.settings.mockResolvedValue({ monthlyReportEnabled: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("D4 and D5 on Results", () => {
  it("shows both cards with the report's numbers", async () => {
    await render(sampleReport({ reengage, gaps }));
    expect(card("results-reengage")?.textContent).toContain("Started again7");
    expect(card("results-reengage")?.textContent).toContain("is counted in the funnel on its new start date");
    expect(card("results-gaps")?.textContent).toContain("Passed to you5");
    expect(card("results-gaps")?.textContent).toContain('=HYPERLINK("x")');
  });

  it("says Not measured, not zero, before the switch was ever on", async () => {
    await render(sampleReport({ reengage: { ...reengage, enabled: false }, gaps: unmeasured }));
    expect(card("results-gaps")?.textContent).toContain("Passed to youNot measured");
    expect(card("results-reengage")?.textContent).toContain("No new lead is started again.");
  });

  it("has CSV rows, with formulas made harmless", () => {
    const csv = buildResultsCsv(sampleReport({ reengage, gaps }));
    expect(csv).toContain("Written to again after a quiet period");
    expect(csv).toContain("Most asked unanswered questions");
    expect(csv).not.toMatch(/(^|,|\n)"?=HYPERLINK/);
    expect(buildResultsCsv(sampleReport({ gaps: unmeasured }))).toContain("not measured");
    expect(buildResultsCsv(sampleReport())).not.toContain("Written to again");
  });
});
