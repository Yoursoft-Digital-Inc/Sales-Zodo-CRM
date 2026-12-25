// @vitest-environment jsdom
// Phase 4 browser-check fixes: switches that keep keyboard focus, asking before unsaved typing is lost on a tab change,
// and focus after a question leaves the list.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getSettings: vi.fn(), updateSettings: vi.fn(), pauseAll: vi.fn(), resumeAll: vi.fn(), list: vi.fn(),
  gaps: vi.fn(), answerGap: vi.fn(), dismissGap: vi.fn(), restoreGap: vi.fn(),
}));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: confirm }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }), useCanPerformAction: () => true }));
vi.mock("@/pages/workspace-tpl/parts", async (original) => ({
  ...(await original<typeof import("@/pages/workspace-tpl/parts")>()),
  TplPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("./CallsSettings", () => ({ CallsSettings: () => null }));
vi.mock("./MessagingSettings", () => ({ MessagingSettings: () => null }));
vi.mock("./MeetingsSettings", () => ({ MeetingsSettings: () => null }));
vi.mock("./IntroTestSettings", () => ({ IntroTestSettings: () => null }));

import AISalesRep from "@/pages/ai/AISalesRep";
import { KnowledgeGapsCard } from "./KnowledgeGapsCard";

const settings = {
  id: "s1", tenantId: "t1", enabled: true, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false,
  knowledge: { pitch: "We sell pumps", callToAction: "A call", products: [{ name: "Pump", description: "" }] },
  emailSteps: 4, stepGapDays: [0, 3, 7, 12], quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5],
  maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false, reengageEnabled: false, reengageAfterDays: 60,
  knowledgeGapsEnabled: false,
};
const gap = (id: string) => ({
  id, question: `Question ${id}?`, status: "OPEN", timesAsked: 1, leadCount: 1, askedAgain: false,
  firstAskedAt: "2026-12-01T10:00:00Z", lastAskedAt: "2026-12-20T10:00:00Z", closedAt: null, leads: [],
});

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><BrowserRouter>{node}</BrowserRouter></QueryClientProvider>));
  await flush();
}
const toggle = (label: string) => document.body.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;
const tab = (label: string) => [...document.body.querySelectorAll('[role="tab"]')].find((t) => t.textContent === label) as HTMLButtonElement;
const click = async (el: HTMLElement) => { await act(async () => el.click()); await flush(); };

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/ai/sales-rep?tab=settings");
  api.getSettings.mockResolvedValue({ settings, knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("instant-save switches", () => {
  for (const [label, key] of [["Assign new leads automatically", "autoAssignNewLeads"], ["Allow personal email addresses", "allowPersonalEmails"]] as const) {
    it(`${label}: saved at once, stays focusable while saving, a repeat press is ignored`, async () => {
      api.updateSettings.mockReturnValue(new Promise(() => undefined));
      await render(<AISalesRep />);
      const sw = document.body.querySelector(`[role="switch"][aria-label^="${label.slice(0, 16)}"]`) as HTMLButtonElement;
      sw.focus();
      await click(sw);
      await click(sw);
      expect(api.updateSettings).toHaveBeenCalledTimes(1);
      expect(api.updateSettings).toHaveBeenCalledWith({ [key]: true });
      expect(sw.disabled).toBe(false);
      expect(sw.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe("true");
      expect(document.activeElement).toBe(sw);
    });
  }
});

describe("unsaved typing and the tabs", () => {
  const typeSteps = async () => {
    const el = document.body.querySelector('input[type="number"][max="6"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "5");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  };

  it("asks first; staying keeps the tab and the typing, leaving changes the tab", async () => {
    await render(<AISalesRep />);
    await typeSteps();
    confirm.mockResolvedValue(false);
    await click(tab("Leads"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?tab=settings");
    expect((document.body.querySelector('input[type="number"][max="6"]') as HTMLInputElement).value).toBe("5");
    confirm.mockResolvedValue(true);
    api.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    await click(tab("Leads"));
    expect(window.location.search).toBe("?tab=leads");
  });

  it("does not ask when nothing was typed", async () => {
    await render(<AISalesRep />);
    api.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    await click(tab("Leads"));
    expect(confirm).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?tab=leads");
  });
});

describe("questions card focus", () => {
  it("after a question is dismissed, focus goes to the next one", async () => {
    api.gaps.mockResolvedValueOnce({ enabled: true, items: [gap("g1"), gap("g2")], total: 2 }).mockResolvedValue({ enabled: true, items: [gap("g2")], total: 1 });
    api.dismissGap.mockResolvedValue({ gap: gap("g1") });
    await render(<KnowledgeGapsCard isAdmin />);
    const dismiss = [...document.body.querySelectorAll("li button")].find((b) => b.textContent === "Dismiss") as HTMLButtonElement;
    dismiss.focus();
    await click(dismiss);
    expect(document.activeElement?.closest("li")?.textContent).toContain("Question g2?");
  });
});
