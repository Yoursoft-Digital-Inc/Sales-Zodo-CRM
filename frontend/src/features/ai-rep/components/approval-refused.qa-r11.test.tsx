// @vitest-environment jsdom
// QA 2 (round 11): after a refused approval the list is read again. What the owner typed must survive when the draft can
// still be approved, and a run that can no longer be approved must not show its draft, whatever its status.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), approve: vi.fn(), stop: vi.fn() }));
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));

import { ApprovalsTab } from "./ApprovalsTab";

const row = (status: string) => ({ id: "e1", leadId: "l1", lead: { id: "l1", name: "Ana Ruiz" }, status, step: 0, emailSteps: 2, pendingDraft: { subject: "Hello", bodyText: "Body" } });
let status = "PENDING_APPROVAL";
let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Approve and send") as HTMLButtonElement | undefined;
const render = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ApprovalsTab /></MemoryRouter></QueryClientProvider>));
  await flush();
};

beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockImplementation(async (p: { status: string }) => ({ items: p.status === "PENDING_APPROVAL" ? [row(status)] : [], nextCursor: null }));
  status = "PENDING_APPROVAL";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("QA R11: a refused approval", () => {
  it("keeps the owner's edits when it can be tried again, and sends them the second time", async () => {
    api.approve.mockRejectedValueOnce(new Error("Cannot send right now: an email is not checked yet")).mockResolvedValue({});
    await render();
    const input = host.querySelector("input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "My own subject");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button()!.click());
    await flush();
    expect((host.querySelector("input") as HTMLInputElement).value).toBe("My own subject");
    await act(async () => button()!.click());
    await flush();
    expect(api.approve.mock.calls[1]).toEqual(["e1", { subject: "My own subject", body: "Body" }]);
  });

  for (const gone of ["STOPPED", "COMPLETED", "PAUSED", "ACTIVE"]) {
    it(`drops the draft once the run is ${gone}`, async () => {
      api.approve.mockImplementation(async () => { status = gone; throw new Error("Cannot send"); });
      await render();
      await act(async () => button()!.click());
      await flush();
      expect(button()).toBeUndefined();
    });
  }
});
