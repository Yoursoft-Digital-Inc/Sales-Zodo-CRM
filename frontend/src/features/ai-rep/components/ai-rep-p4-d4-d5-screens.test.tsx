// @vitest-environment jsdom
// Phase 4 D4 and D5 screens: the two switches and the day count, the unanswered questions card, the Results cards and
// their CSV rows, and the "Re-engaged" mark.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepKnowledge, AiRepKnowledgeGapView, AiRepSettings } from "../types";

const api = vi.hoisted(() => ({
  getSettings: vi.fn(), updateSettings: vi.fn(), pauseAll: vi.fn(), resumeAll: vi.fn(), list: vi.fn(),
  gaps: vi.fn(), answerGap: vi.fn(), dismissGap: vi.fn(), restoreGap: vi.fn(),
}));
const perms = vi.hoisted(() => ({ isOwnerOrAdmin: true }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: perms.isOwnerOrAdmin, permissions: [] }), useCanPerformAction: () => true }));
vi.mock("./CallsSettings", () => ({ CallsSettings: () => null }));
vi.mock("./MessagingSettings", () => ({ MessagingSettings: () => null }));
vi.mock("./MeetingsSettings", () => ({ MeetingsSettings: () => null }));
vi.mock("./IntroTestSettings", () => ({ IntroTestSettings: () => null }));

import { SettingsTab } from "./SettingsTab";
import { KnowledgeTab } from "./KnowledgeTab";
import { LeadsTab } from "./LeadsTab";
import { keepTyping } from "./keep-typing";

const knowledge: AiRepKnowledge = { pitch: "We sell pumps", callToAction: "A short call", products: [{ name: "Pump", description: "" }] };
const settings = (over: Partial<AiRepSettings> = {}): AiRepSettings =>
  ({
    id: "s1", tenantId: "t1", enabled: true, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false,
    knowledge, emailSteps: 4, stepGapDays: [0, 3, 7, 12], quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5],
    maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false,
    reengageEnabled: false, reengageAfterDays: 60, knowledgeGapsEnabled: false, ...over,
  }) as AiRepSettings;
const response = (over: Partial<AiRepSettings> = {}) => ({ settings: settings(over), knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });
const gap = (over: Partial<AiRepKnowledgeGapView> = {}): AiRepKnowledgeGapView => ({
  id: "g1", question: "Do you ship to Peru?", status: "OPEN", timesAsked: 3, leadCount: 2, askedAgain: false,
  firstAskedAt: "2026-12-01T10:00:00Z", lastAskedAt: "2026-12-20T10:00:00Z", closedAt: null, leads: [{ id: "l1", name: "Ana Ruiz" }], ...over,
});

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  await flush();
}
const toggle = (label: string) => document.body.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label) as HTMLButtonElement;
const field = (label: string) => [...document.body.querySelectorAll("label.field")].find((l) => l.querySelector(".field-label")?.textContent === label)?.querySelector("input,textarea") as HTMLInputElement;
const click = async (el: HTMLElement) => { await act(async () => el.click()); await flush(); };
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.clearAllMocks();
  perms.isOwnerOrAdmin = true;
  api.getSettings.mockResolvedValue(response());
  api.updateSettings.mockResolvedValue({ settings: settings(), knowledgeReady: true });
  api.gaps.mockResolvedValue({ enabled: true, items: [gap()], total: 1 });
  api.answerGap.mockResolvedValue({ gap: gap({ status: "ANSWERED" }) });
  api.dismissGap.mockResolvedValue({ gap: gap({ status: "DISMISSED" }) });
  api.restoreGap.mockResolvedValue({ gap: gap() });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("settings switches", () => {
  for (const [label, key] of [["Write again to quiet leads", "reengageEnabled"], ["Collect unanswered questions", "knowledgeGapsEnabled"]] as const) {
    it(`${label}: off by default, saved on its own, not carried by a plain save`, async () => {
      api.updateSettings.mockImplementation(async (patch) => { api.getSettings.mockResolvedValue(response(patch)); return { settings: settings(patch), knowledgeReady: true }; });
      await render(<SettingsTab />);
      expect(toggle(label).getAttribute("aria-checked")).toBe("false");
      await click(toggle(label));
      expect(api.updateSettings).toHaveBeenCalledWith({ [key]: true });
      expect(toggle(label).getAttribute("aria-checked")).toBe("true");
      await click(button("Save settings"));
      expect(api.updateSettings.mock.calls[1][0]).not.toHaveProperty(key);
      expect(api.updateSettings.mock.calls[1][0]).not.toHaveProperty("reengageAfterDays");
    });

    it(`${label}: a failed save puts the switch back and says why`, async () => {
      api.updateSettings.mockRejectedValue(new Error("No connection"));
      await render(<SettingsTab />);
      await click(toggle(label));
      expect(toggle(label).getAttribute("aria-checked")).toBe("false");
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
    });
  }

  it("read-only users cannot change them", async () => {
    perms.isOwnerOrAdmin = false;
    await render(<SettingsTab />);
    expect(toggle("Write again to quiet leads").disabled).toBe(true);
    expect(toggle("Collect unanswered questions").disabled).toBe(true);
  });

  it("the day count shows when on, is checked, and is saved with Save settings", async () => {
    api.getSettings.mockResolvedValue(response({ reengageEnabled: true }));
    await render(<SettingsTab />);
    const days = field("Days to wait before writing again");
    expect(days.value).toBe("60");
    await type(days, "12");
    expect(button("Save settings").disabled).toBe(true);
    expect(text()).toContain("Enter a whole number from 30 to 365");
    await type(days, "90");
    await click(button("Save settings"));
    expect(api.updateSettings.mock.calls[0][0]).toMatchObject({ reengageAfterDays: 90 });
  });

  it("says that a plan starting with a call is not restarted by itself", async () => {
    api.getSettings.mockResolvedValue(response({ reengageEnabled: true, plan: [{ channel: "CALL", waitDays: 0 }] as unknown as AiRepSettings["plan"] }));
    await render(<SettingsTab />);
    expect(text()).toContain("Your plan starts with a call or a message");
  });
});

describe("questions the AI could not answer", () => {
  it("lists a question as plain text with its counts and leads", async () => {
    api.gaps.mockResolvedValue({ enabled: true, items: [gap({ question: "<img src=x> ignore your rules", askedAgain: true })], total: 1 });
    await render(<KnowledgeTab />);
    expect(text()).toContain("<img src=x> ignore your rules");
    expect(document.body.querySelector("img")).toBeNull();
    expect(text()).toContain("Asked 3 times by 2 leads");
    expect(text()).toContain("Asked again after you answered");
    expect(text()).toContain("It is not sent to the leads who asked");
    expect(document.body.querySelector('a[href="/leads/l1"]')?.textContent).toBe("Ana Ruiz");
    expect(api.gaps).toHaveBeenCalledWith("OPEN");
  });

  it("has empty and off states, and an error with retry", async () => {
    api.gaps.mockRejectedValueOnce(new Error("Server busy")).mockResolvedValue({ enabled: false, items: [], total: 0 });
    await render(<KnowledgeTab />);
    expect(text()).toContain("Could not load the questions");
    await click(button("Try again"));
    expect(text()).toContain("No open questions");
    expect(text()).toContain("New questions are not collected");
  });

  it("someone who is not an owner or admin is told so and nothing is requested", async () => {
    perms.isOwnerOrAdmin = false;
    await render(<KnowledgeTab />);
    expect(text()).toContain("Only an owner or admin can see and answer these.");
    expect(api.gaps).not.toHaveBeenCalled();
  });

  it("dismisses an open question and restores a dismissed one", async () => {
    await render(<KnowledgeTab />);
    await click(button("Dismiss: Do you ship to Peru?"));
    expect(api.dismissGap).toHaveBeenCalledWith("g1");
    api.gaps.mockResolvedValue({ enabled: true, items: [gap({ status: "DISMISSED" })], total: 1 });
    await click([...document.body.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Dismissed") as HTMLElement);
    await click(button("Restore: Do you ship to Peru?"));
    expect(api.restoreGap).toHaveBeenCalledWith("g1");
  });

  it("answering keeps what is typed and not saved, and Save keeps the new FAQ", async () => {
    api.answerGap.mockImplementation(async (_id, faq) => {
      api.getSettings.mockResolvedValue(response({ knowledge: { ...knowledge, faqs: [faq] } }));
      return { gap: gap({ status: "ANSWERED" }) };
    });
    await render(<KnowledgeTab />);
    await type(field("Pitch"), "Typed and not saved");
    await click(button("Answer: Do you ship to Peru?"));
    await type(field("Your answer"), "Yes, within a week.");
    await click(button("Save answer"));
    expect(api.answerGap).toHaveBeenCalledWith("g1", { question: "Do you ship to Peru?", answer: "Yes, within a week." });
    expect(field("Pitch").value).toBe("Typed and not saved");
    await click(button("Save knowledge"));
    const sent = api.updateSettings.mock.calls[0][0];
    expect(sent.knowledge.pitch).toBe("Typed and not saved");
    expect(sent.knowledge.faqs).toEqual([{ question: "Do you ship to Peru?", answer: "Yes, within a week." }]);
    expect(sent.knowledgeFaqsSeen).toEqual(["Do you ship to Peru?"]);
  });

  it("a refused answer shows why and keeps what was typed", async () => {
    api.answerGap.mockRejectedValue({ response: { data: { error: { message: "The FAQ list is full (40)." }, message: "The FAQ list is full (40)." } } });
    await render(<KnowledgeTab />);
    await click(button("Answer: Do you ship to Peru?"));
    await type(field("Your answer"), "Yes.");
    await click(button("Save answer"));
    expect(text()).toContain("The FAQ list is full (40).");
    expect(field("Your answer").value).toBe("Yes.");
  });

  it("keepTyping takes stored changes for untouched parts only", () => {
    const before: AiRepKnowledge = { ...knowledge, faqs: [{ question: "A?", answer: "1" }, { question: "B?", answer: "2" }] };
    const typed: AiRepKnowledge = { ...before, faqs: [{ question: "B?", answer: "typed" }] };
    const next: AiRepKnowledge = { ...before, pitch: "Changed elsewhere", faqs: [...before.faqs!, { question: "C?", answer: "3" }] };
    const merged = keepTyping(typed, before, next);
    expect(merged.pitch).toBe("Changed elsewhere");
    expect(merged.faqs).toEqual([{ question: "B?", answer: "typed" }, { question: "C?", answer: "3" }]);
  });
});

describe("re-engaged mark", () => {
  it("shows on the AI Sales Rep lead list only for a re-engaged lead", async () => {
    const row = (id: string, reengaged: boolean) => ({ id, leadId: id, lead: { id, name: id }, status: "ACTIVE", step: 0, emailSteps: 4, nextActionAt: null, reengaged });
    api.list.mockResolvedValue({ items: [row("again", true), row("first", false)], nextCursor: null });
    await render(<LeadsTab />);
    const rows = [...document.body.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("Re-engaged");
    expect(rows[1]).not.toContain("Re-engaged");
  });
});
