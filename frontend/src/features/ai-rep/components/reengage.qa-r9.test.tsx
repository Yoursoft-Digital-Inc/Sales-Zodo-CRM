// @vitest-environment jsdom
// QA 2 (round 9), D5 screens: the "Re-engaged" mark on approvals and on the lead page card, the day field, and the CSV row.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepSettings } from "../types";
import { sampleReport } from "../reports/reports-fixture";
import { buildResultsCsv } from "../reports/reports-csv";

const api = vi.hoisted(() => ({
  getSettings: vi.fn(), updateSettings: vi.fn(), pauseAll: vi.fn(), resumeAll: vi.fn(), list: vi.fn(), forLead: vi.fn(),
  calls: vi.fn(), enroll: vi.fn(), approve: vi.fn(), stop: vi.fn(), takeover: vi.fn(), doNotCall: vi.fn(),
}));
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/features/ai-rep/services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/features/leads", () => ({ updateLead: vi.fn() }));
vi.mock("@/hooks/usePermissionAccess", () => ({
  usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }),
  useCanPerformAction: () => true,
}));
vi.mock("./CallsSettings", () => ({ CallsSettings: () => null }));
vi.mock("./MessagingSettings", () => ({ MessagingSettings: () => null }));
vi.mock("./MeetingsSettings", () => ({ MeetingsSettings: () => null }));
vi.mock("./IntroTestSettings", () => ({ IntroTestSettings: () => null }));

import { ApprovalsTab } from "./ApprovalsTab";
import { LeadAiCard } from "./LeadAiCard";
import { SettingsTab } from "./SettingsTab";

let server: AiRepSettings;
const settings = () =>
  ({
    id: "s1", tenantId: "t1", enabled: true, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false,
    knowledge: { pitch: "p", callToAction: "c", products: [{ name: "x", description: "" }] }, emailSteps: 4, stepGapDays: [0, 3, 7, 12],
    quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5], maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false,
    threadMatchEnabled: false, reengageEnabled: true, reengageAfterDays: 60, knowledgeGapsEnabled: false,
  }) as AiRepSettings;
const response = () => ({ settings: structuredClone(server), knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });
const enrollment = (reengaged: boolean, over: Record<string, unknown> = {}) => ({
  id: "e1", leadId: "l1", status: "PENDING_APPROVAL", step: 0, emailSteps: 4, reengaged, pendingDraft: { subject: "Hello", bodyText: "Body" },
  lead: { id: "l1", name: "Ada Lovelace", companyName: "Engines", email: "ada@engines.example" }, ...over,
});

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  await flush();
}
const text = () => host.textContent ?? "";
const sw = (label: string) => host.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const days = () => [...host.querySelectorAll("label.field")].find((l) => l.querySelector(".field-label")?.textContent === "Days to wait before writing again")?.querySelector("input") as HTMLInputElement | undefined;
const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const click = async (el: HTMLElement) => { await act(async () => el.click()); await flush(); };

beforeEach(() => {
  vi.clearAllMocks();
  server = settings();
  api.getSettings.mockImplementation(async () => response());
  api.updateSettings.mockImplementation(async (patch: Partial<AiRepSettings>) => { server = { ...server, ...patch }; return response(); });
  api.calls.mockResolvedValue({ items: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("QA R9: the Re-engaged mark", () => {
  for (const reengaged of [true, false]) {
    it(`approvals, reengaged ${reengaged}`, async () => {
      api.list.mockImplementation(async ({ status }: { status: string }) => ({ items: status === "PENDING_APPROVAL" ? [enrollment(reengaged)] : [], nextCursor: null }));
      await render(<ApprovalsTab />);
      expect(text()).toContain("Ada Lovelace");
      expect(text().includes("Re-engaged")).toBe(reengaged);
    });
    it(`lead page card, reengaged ${reengaged}`, async () => {
      api.forLead.mockResolvedValue({ enrollment: enrollment(reengaged, { status: "ACTIVE" }), events: [] });
      await render(<LeadAiCard leadId="l1" leadName="Ada" hasEmail timezone={null} doNotContact={false} canEdit onSaved={() => {}} />);
      expect(text()).toContain("Step");
      expect(text().includes("Re-engaged")).toBe(reengaged);
    });
  }
});

describe("QA R9: days to wait", () => {
  for (const bad of ["29", "366", "30.5", ""]) {
    it(`"${bad}" cannot be saved`, async () => {
      await render(<SettingsTab />);
      await type(days()!, bad);
      expect(button("Save settings").disabled).toBe(true);
      expect(text()).toContain("Enter a whole number from 30 to 365");
    });
  }
  it("30 and 365 are saved; an unsaved number survives another switch", async () => {
    await render(<SettingsTab />);
    for (const value of ["30", "365"]) {
      await type(days()!, value);
      await click(sw("Recognise replies from other addresses"));
      expect(days()!.value).toBe(value);
      await click(button("Save settings"));
      expect(server.reengageAfterDays).toBe(Number(value));
    }
  });
  it("an unreadable number never blocks Save once the switch is off", async () => {
    await render(<SettingsTab />);
    await type(days()!, "5");
    await click(sw("Write again to quiet leads"));
    expect(days()).toBeUndefined();
    expect(button("Save settings").disabled).toBe(false);
    await click(button("Save settings"));
    expect(server.reengageAfterDays).toBe(60);
  });
});

describe("QA R9: CSV", () => {
  it("writes the report's numbers in the order of the headings", () => {
    const csv = buildResultsCsv(sampleReport({ reengage: { enabled: true, reengaged: 4, firstEmails: 3, replied: 2, interested: 1, meetings: 0, waiting: 5 } }));
    const lines = csv.split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes("Written to again after a quiet period"));
    const cells = (l: string) => l.split(",").map((c) => c.replace(/^"|"$/g, ""));
    expect(cells(lines[at + 1])).toEqual(["Switched on", "Started again", "First emails sent", "Replied or answered", "Interested", "Meetings", "Waiting for their date today"]);
    expect(cells(lines[at + 2])).toEqual(["yes", "4", "3", "2", "1", "0", "5"]);
  });
});
