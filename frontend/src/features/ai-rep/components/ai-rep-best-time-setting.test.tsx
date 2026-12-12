// @vitest-environment jsdom
// Phase 4 D1: the "Best time to call" switch in Settings, Phone calls. Off by default; saved at once; reverts on error.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepSettings } from "../types";

const api = vi.hoisted(() => ({ updateSettings: vi.fn(), voiceConnection: vi.fn() }));
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));

import { CallsSettings } from "./CallsSettings";

const settings = (over: Partial<AiRepSettings> = {}): AiRepSettings =>
  ({
    id: "s1", tenantId: "t1", enabled: true, paused: false, mode: "APPROVE_FIRST", autoAssignNewLeads: false, knowledge: {}, emailSteps: 4, stepGapDays: [0, 3, 7, 12],
    quietStart: "09:00", quietEnd: "18:00", sendDays: [1, 2, 3, 4, 5], maxPerLeadPerDay: 1, maxPerTenantPerDay: 100, allowPersonalEmails: false,
    plan: null, callsEnabled: true, callStart: "09:30", callEnd: "17:30", callDays: [1, 2, 3, 4, 5], maxCallAttempts: 3, maxCallsPerDay: 50, voiceAgentId: "a1",
    ...over,
  }) as AiRepSettings;

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>));
  await flush();
}
const toggle = () => document.body.querySelector('[role="switch"][aria-label="Best time to call"]') as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  api.voiceConnection.mockResolvedValue({ connected: false, webhookPath: "/x" });
  api.updateSettings.mockResolvedValue({ settings: settings(), knowledgeReady: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("Best time to call setting", () => {
  it("is off by default and says what happens instead", async () => {
    await render(<CallsSettings settings={settings()} readOnly={false} />);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("in the other half of the day");
  });

  it("switching it on saves only that field", async () => {
    await render(<CallsSettings settings={settings()} readOnly={false} />);
    await act(async () => toggle().click());
    await flush();
    expect(api.updateSettings).toHaveBeenCalledWith({ bestCallTimeEnabled: true });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("a failed save puts the switch back", async () => {
    api.updateSettings.mockRejectedValue(new Error("no"));
    await render(<CallsSettings settings={settings()} readOnly={false} />);
    await act(async () => toggle().click());
    await flush();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("read-only users cannot change it", async () => {
    await render(<CallsSettings settings={settings({ bestCallTimeEnabled: true })} readOnly />);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(toggle().disabled).toBe(true);
  });
});
