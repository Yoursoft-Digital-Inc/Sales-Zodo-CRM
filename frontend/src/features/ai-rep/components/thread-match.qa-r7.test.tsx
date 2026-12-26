// @vitest-environment jsdom
// QA 2 (round 7): Phase 4 D3 screens at component level: the Settings switch and the Results card with its CSV.
// Tests named P4-R7-BUG-* are findings and fail until fixed.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepSettings } from "../types";
import { sampleReport } from "../reports/reports-fixture";

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn(), pauseAll: vi.fn(), resumeAll: vi.fn() }));
const reports = vi.hoisted(() => ({ results: vi.fn(), settings: vi.fn(), saveSettings: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("../reports/reports-service", () => ({ reportsApi: reports }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }) }));
vi.mock("./CallsSettings", () => ({ CallsSettings: () => null }));
vi.mock("./MessagingSettings", () => ({ MessagingSettings: () => null }));
vi.mock("./MeetingsSettings", () => ({ MeetingsSettings: () => null }));
vi.mock("./IntroTestSettings", () => ({ IntroTestSettings: () => null }));

import { SettingsTab } from "./SettingsTab";
import { ResultsTab } from "../reports/ResultsTab";
import { buildResultsCsv } from "../reports/reports-csv";

const settings = (over: Partial<AiRepSettings> = {}): AiRepSettings =>
  ({
    id: "s1", tenantId: "t1", enabled: true, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false,
    knowledge: { pitch: "p", callToAction: "c", products: [{ name: "x", description: "" }] }, emailSteps: 4, stepGapDays: [0, 3, 7, 12],
    quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5], maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false,
    threadMatchEnabled: false,
    ...over,
  }) as AiRepSettings;
const response = (over: Partial<AiRepSettings> = {}) => ({ settings: settings(over), knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render(node: JSX.Element) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  await flush();
}
const toggle = () => host.querySelector('[role="switch"][aria-label="Recognise replies from other addresses"]') as HTMLButtonElement;
const card = () => host.querySelector('[data-testid="results-thread-match"]')?.textContent ?? "";

beforeEach(() => {
  vi.clearAllMocks();
  api.getSettings.mockResolvedValue(response());
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("QA R7: thread match switch", () => {
  it("a failed save puts the switch back and says why", async () => {
    api.updateSettings.mockRejectedValue(new Error("Database is busy"));
    await render(<SettingsTab />);
    await act(async () => toggle().click());
    await flush();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive", description: expect.stringContaining("Database is busy") }));
  });

  it("cannot be clicked again while it is saving", async () => {
    api.updateSettings.mockReturnValue(new Promise(() => undefined));
    await render(<SettingsTab />);
    await act(async () => toggle().click());
    await flush();
    await act(async () => toggle().click());
    await flush();
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
  });

  it("P4-R7-BUG-5: switching it keeps a value typed but not yet saved in the same card", async () => {
    let saved = false;
    api.getSettings.mockImplementation(async () => response({ threadMatchEnabled: saved }));
    api.updateSettings.mockImplementation(async () => { saved = true; return response({ threadMatchEnabled: true }); });
    await render(<SettingsTab />);
    const input = [...host.querySelectorAll("input")].find((i) => i.value === "100") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "250");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("250");
    await act(async () => toggle().click());
    await flush();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(input.value).toBe("250");
  });
});

describe("QA R7: thread match card and CSV", () => {
  const withMatch = (threadMatch: { enabled: boolean; emailReplies: number; byThread: number; leadsByThread: number }) => ({ ...sampleReport(), threadMatch });

  it("no email replies: zeros and no made-up percentage", async () => {
    reports.results.mockResolvedValue(withMatch({ enabled: true, emailReplies: 0, byThread: 0, leadsByThread: 0 }));
    await render(<ResultsTab />);
    expect(card()).toContain("from another address");
    expect(card()).not.toMatch(/NaN|Infinity|% of email replies/);
  });

  it("1 of 3 is 33.3%; counts made before it was switched off still show", async () => {
    reports.results.mockResolvedValue(withMatch({ enabled: false, emailReplies: 3, byThread: 1, leadsByThread: 1 }));
    await render(<ResultsTab />);
    expect(card()).toContain("Off");
    expect(card()).toContain("33.3% of email replies");
    expect(card()).toMatch(/Leads linked by thread1/);
  });

  it("CSV says no when off and carries the counts", () => {
    expect(buildResultsCsv(withMatch({ enabled: false, emailReplies: 3, byThread: 1, leadsByThread: 1 }))).toContain("no,3,1,1");
  });
});
