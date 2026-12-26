// @vitest-environment jsdom
// Phase 4 D2: the "First email test" card on the Results tab (off, collecting, ready to pick, picked), the owner's pick
// (confirmed first, only when the server says it can be picked), its CSV section, and the settings card (off by default,
// both versions needed, saved as the server stores them, read-only for non-admins).
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyReport, sampleReport } from "./reports-fixture";

const api = vi.hoisted(() => ({ results: vi.fn(), settings: vi.fn(), saveSettings: vi.fn(), introTest: vi.fn(), saveIntroTest: vi.fn(), pickIntroWinner: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("./reports-service", () => ({ reportsApi: api }));
vi.mock("./reports-csv", async (orig) => ({ ...(await orig<typeof import("./reports-csv")>()), downloadCsv: vi.fn() }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: confirm }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }) }));

import { ResultsTab } from "./ResultsTab";
import { buildResultsCsv } from "./reports-csv";
import { IntroTestSettings } from "../components/IntroTestSettings";
import { introProblem } from "../components/intro-test-format";

let root: Root;
let host: HTMLDivElement;
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
async function render(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>); });
  await flush();
}
const card = () => host.querySelector('[data-testid="results-intro-test"]');
const buttons = (label: RegExp) => Array.from(host.querySelectorAll("button")).filter((b) => label.test(b.textContent ?? ""));
const type = async (el: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};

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

describe("First email test card", () => {
  it("ready: both versions with their reply rates, the leader marked, and a pick only after confirming", async () => {
    api.results.mockResolvedValue(sampleReport());
    api.pickIntroWinner.mockResolvedValue({});
    await render(<ResultsTab />);
    const t = card()?.textContent ?? "";
    expect(t).toContain("Ready to pick");
    expect(t).toContain("Version B has the higher reply rate. Nothing changes until you pick one.");
    expect(t).toContain("Open with a one-line customer story.");
    expect(t).toContain("17.8%");
    expect(t).toContain("Leading");

    confirm.mockResolvedValueOnce(false);
    await act(async () => buttons(/^Use B$/)[0].click());
    await flush();
    expect(api.pickIntroWinner).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    await act(async () => buttons(/^Use B$/)[0].click());
    await flush();
    expect(api.pickIntroWinner).toHaveBeenCalledWith("B");
  });

  it("collecting: no leader and no pick until each version has 100 sends", async () => {
    const r = sampleReport();
    r.introTest = { ...r.introTest!, ready: false, leader: null, canPick: false, variants: r.introTest!.variants.map((v, i) => ({ ...v, sends: i ? 40 : 55 })) };
    api.results.mockResolvedValue(r);
    await render(<ResultsTab />);
    const t = card()?.textContent ?? "";
    expect(t).toContain("Not enough data yet");
    expect(t).toContain("once each version has 100 sends (the fewer has 40)");
    expect(t).toContain("of 100 needed");
    expect(t).not.toContain("Leading");
    expect(buttons(/^Use [AB]$/)).toHaveLength(0);
  });

  it("picked: says which version every new lead gets, and the split can be resumed", async () => {
    const r = sampleReport();
    r.introTest = { ...r.introTest!, testing: false, winner: "A", pickedAt: "2026-12-10T00:00:00.000Z", canPick: false };
    api.results.mockResolvedValue(r);
    api.pickIntroWinner.mockResolvedValue({});
    await render(<ResultsTab />);
    expect(card()?.textContent).toContain("Every new lead gets version A");
    expect(buttons(/^Use [AB]$/)).toHaveLength(0);
    await act(async () => buttons(/Split leads between both versions again/)[0].click());
    await flush();
    expect(api.pickIntroWinner).toHaveBeenCalledWith(null);
  });

  it("off: says where to switch it on; an older server without the block shows no card", async () => {
    api.results.mockResolvedValue({ ...sampleReport(), introTest: emptyReport().introTest });
    await render(<ResultsTab />);
    expect(card()?.textContent).toContain("Off");
    expect(card()?.textContent).toContain("in Settings, First email test");
    act(() => root.unmount());
    root = createRoot(host);
    api.results.mockResolvedValue({ ...sampleReport(), introTest: undefined });
    await render(<ResultsTab />);
    expect(card()).toBeNull();
  });

  it("the CSV has an intro test section", () => {
    const csv = buildResultsCsv(sampleReport());
    expect(csv).toContain("Intro test (whole test since 2026-11-01, needs 100 sends per version; ready to pick)");
    expect(csv).toContain("B,Open with a one-line customer story.,118,21,17.8,9,7.6,yes,no");
  });
});

describe("First email test settings", () => {
  const stored = { enabled: false, a: "", b: "", testId: null, startedAt: null, winner: null, pickedAt: null, pickedByUserId: null };
  const toggle = () => host.querySelector('[role="switch"][aria-label="Test two first emails"]') as HTMLButtonElement;
  const save = () => buttons(/Save first email test/)[0];

  it("is off by default; switching on needs two different versions; saves them as the server stores them", async () => {
    api.introTest.mockResolvedValue(stored);
    api.saveIntroTest.mockResolvedValue({ ...stored, enabled: true, a: "Ask a question", b: "Tell a story", testId: "t1" });
    await render(<IntroTestSettings readOnly={false} />);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain("Every first email is written the same way, as before.");
    expect(save().disabled).toBe(true);

    await act(async () => toggle().click());
    expect(host.textContent).toContain("Write both versions before switching the test on.");
    expect(save().disabled).toBe(true);
    await type(host.querySelector('textarea[aria-label="Version A"]') as HTMLTextAreaElement, "  Ask a\n question ");
    await type(host.querySelector('textarea[aria-label="Version B"]') as HTMLTextAreaElement, "ask a question");
    expect(host.textContent).toContain("The two versions must be different.");
    await type(host.querySelector('textarea[aria-label="Version B"]') as HTMLTextAreaElement, "Tell a story");
    expect(save().disabled).toBe(false);
    await act(async () => save().click());
    await flush();
    expect(api.saveIntroTest).toHaveBeenCalledWith({ enabled: true, a: "Ask a question", b: "Tell a story" });
  });

  it("warns that changing a version of a running test starts it again", async () => {
    api.introTest.mockResolvedValue({ ...stored, enabled: true, a: "Ask a question", b: "Tell a story", testId: "t1", winner: "B" });
    await render(<IntroTestSettings readOnly={false} />);
    expect(host.textContent).toContain("Version B picked");
    expect(host.textContent).not.toContain("starts a new test");
    await type(host.querySelector('textarea[aria-label="Version A"]') as HTMLTextAreaElement, "Ask two questions");
    expect(host.textContent).toContain("Changing a version starts a new test: the counts start again from zero and the picked version is cleared.");
  });

  it("read-only users see a note and nothing is requested", async () => {
    await render(<IntroTestSettings readOnly />);
    expect(host.textContent).toContain("Only an owner or admin");
    expect(api.introTest).not.toHaveBeenCalled();
  });

  it("introProblem", () => {
    expect(introProblem({ enabled: false, a: "", b: "" })).toBeNull();
    expect(introProblem({ enabled: true, a: "x", b: "" })).toMatch(/both versions/);
    expect(introProblem({ enabled: false, a: "x".repeat(501), b: "" })).toMatch(/at most 500/);
  });
});
