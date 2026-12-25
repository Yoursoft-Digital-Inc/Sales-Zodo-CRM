// @vitest-environment jsdom
// Phase 4 D3: the "Recognise replies from other addresses" switch in Settings, Limits and leads. Off by default; saved at once on its own
// (a plain "Save settings" never carries it); reverts on error; read-only users cannot change it.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepSettings } from "../types";

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn(), pauseAll: vi.fn(), resumeAll: vi.fn() }));
const perms = vi.hoisted(() => ({ isOwnerOrAdmin: true }));
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: perms.isOwnerOrAdmin, permissions: [] }) }));
// The other settings cards have their own tests.
vi.mock("./CallsSettings", () => ({ CallsSettings: () => null }));
vi.mock("./MessagingSettings", () => ({ MessagingSettings: () => null }));
vi.mock("./MeetingsSettings", () => ({ MeetingsSettings: () => null }));
vi.mock("./IntroTestSettings", () => ({ IntroTestSettings: () => null }));

import { SettingsTab } from "./SettingsTab";

const settings = (over: Partial<AiRepSettings> = {}): AiRepSettings =>
  ({
    id: "s1", tenantId: "t1", enabled: true, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false,
    knowledge: { pitch: "p", callToAction: "c", products: [{ name: "x", description: "" }] }, emailSteps: 4, stepGapDays: [0, 3, 7, 12],
    quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5], maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false,
    ...over,
  }) as AiRepSettings;
const response = (over: Partial<AiRepSettings> = {}) => ({ settings: settings(over), knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><SettingsTab /></MemoryRouter></QueryClientProvider>));
  await flush();
}
const toggle = () => document.body.querySelector('[role="switch"][aria-label="Recognise replies from other addresses"]') as HTMLButtonElement;
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  perms.isOwnerOrAdmin = true;
  api.getSettings.mockResolvedValue(response());
  api.updateSettings.mockResolvedValue({ settings: settings({ threadMatchEnabled: true }), knowledgeReady: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("Recognise replies from other addresses setting", () => {
  it("is off by default (also for a server that does not send the field) and says what happens instead", async () => {
    await render();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("Only replies from the lead's own email address are picked up.");
  });

  it("switching it on saves only that field, at once", async () => {
    await render();
    await act(async () => toggle().click());
    await flush();
    expect(api.updateSettings).toHaveBeenCalledWith({ threadMatchEnabled: true });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("Those replies always go to you.");
  });

  it("a plain Save settings does not carry it", async () => {
    await render();
    await act(async () => button("Save settings").click());
    await flush();
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
    expect(api.updateSettings.mock.calls[0][0]).not.toHaveProperty("threadMatchEnabled");
  });

  it("a failed save puts the switch back", async () => {
    api.updateSettings.mockRejectedValue(new Error("no"));
    await render();
    await act(async () => toggle().click());
    await flush();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("read-only users see it but cannot change it", async () => {
    perms.isOwnerOrAdmin = false;
    api.getSettings.mockResolvedValue(response({ threadMatchEnabled: true }));
    await render();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(toggle().disabled).toBe(true);
  });
});
