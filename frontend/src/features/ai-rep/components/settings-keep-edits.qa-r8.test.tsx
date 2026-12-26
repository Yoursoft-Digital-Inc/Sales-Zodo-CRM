// @vitest-environment jsdom
// QA 2 (round 8): the fix for P4-R7-BUG-5. Unsaved typing survives a switch, a failed switch reverts only itself, and after
// Save the screen shows what the server kept.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepSettings } from "../types";

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn(), pauseAll: vi.fn(), resumeAll: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: confirm }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }) }));
vi.mock("./CallsSettings", () => ({ CallsSettings: () => null }));
vi.mock("./MessagingSettings", () => ({ MessagingSettings: () => null }));
vi.mock("./MeetingsSettings", () => ({ MeetingsSettings: () => null }));
vi.mock("./IntroTestSettings", () => ({ IntroTestSettings: () => null }));

import { SettingsTab } from "./SettingsTab";

let server: AiRepSettings;
const base = () =>
  ({
    id: "s1", tenantId: "t1", enabled: false, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false,
    knowledge: { pitch: "p", callToAction: "c", products: [{ name: "x", description: "" }] }, emailSteps: 4, stepGapDays: [0, 3, 7, 12],
    quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5], maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false, threadMatchEnabled: false,
  }) as AiRepSettings;
const response = () => ({ settings: structuredClone(server), knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const sw = (label: string) => host.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const inputWith = (value: string) => [...host.querySelectorAll("input")].find((i) => i.value === value) as HTMLInputElement;
const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const click = async (el: HTMLElement) => { await act(async () => el.click()); await flush(); };

beforeEach(async () => {
  vi.clearAllMocks();
  server = base();
  api.getSettings.mockImplementation(async () => response());
  api.updateSettings.mockImplementation(async (patch: Partial<AiRepSettings>) => { server = { ...server, ...patch }; return response(); });
  api.pauseAll.mockImplementation(async () => { server = { ...server, paused: true }; return {}; });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><SettingsTab /></MemoryRouter></QueryClientProvider>));
  await flush();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("QA R8: unsaved typing", () => {
  it("survives the thread switch, the main switch and pause: number, days-from-first, a sending day", async () => {
    await type(inputWith("100"), "250");
    await type(inputWith("0, 3, 7, 12"), "0, 2, 5, 9");
    await click(button("Sat"));
    for (const label of ["Recognise replies from other addresses", "Switch AI Sales Rep on or off", "Pause everything"]) await click(sw(label));
    expect(sw("Recognise replies from other addresses").getAttribute("aria-checked")).toBe("true");
    expect(sw("Pause everything").getAttribute("aria-checked")).toBe("true");
    expect(inputWith("250")).toBeDefined();
    expect(inputWith("0, 2, 5, 9")).toBeDefined();
    expect(button("Sat").getAttribute("aria-pressed")).toBe("true");
  });

  it("survives the two lead switches, which are asked about, stored at once and stay stored after Save", async () => {
    confirm.mockResolvedValue(true);
    await type(inputWith("100"), "250");
    for (const label of ["Assign new leads automatically", "Allow personal email addresses"]) {
      await click(sw(label));
      expect(sw(label).getAttribute("aria-checked")).toBe("true");
    }
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(inputWith("250")).toBeDefined();
    await click(button("Save settings"));
    expect(server).toMatchObject({ autoAssignNewLeads: true, allowPersonalEmails: true, maxPerTenantPerDay: 250 });
  });

  it("Cancel at the question sends nothing, keeps the switch off and keeps the typing; the next press asks again", async () => {
    confirm.mockResolvedValue(false);
    await type(inputWith("100"), "250");
    const labels = ["Assign new leads automatically", "Allow personal email addresses", "Write again to quiet leads", "Assign new leads automatically"];
    for (const label of labels) {
      await click(sw(label));
      expect(sw(label).getAttribute("aria-checked")).toBe("false");
    }
    expect(confirm).toHaveBeenCalledTimes(labels.length);
    expect(api.updateSettings).not.toHaveBeenCalled();
    expect(inputWith("250")).toBeDefined();
  });

  it("a failed main switch reverts only itself", async () => {
    api.updateSettings.mockRejectedValue(new Error("no"));
    await type(inputWith("100"), "250");
    await click(sw("Switch AI Sales Rep on or off"));
    expect(sw("Switch AI Sales Rep on or off").getAttribute("aria-checked")).toBe("false");
    expect(inputWith("250")).toBeDefined();
  });

  it("after Save the screen shows what the server kept, also when the server changed it", async () => {
    api.updateSettings.mockImplementation(async (patch: Partial<AiRepSettings>) => { server = { ...server, ...patch, maxPerTenantPerDay: 200 }; return response(); });
    await type(inputWith("100"), "250");
    await click(button("Save settings"));
    expect(inputWith("200")).toBeDefined();
    expect(inputWith("250")).toBeUndefined();
  });
});
