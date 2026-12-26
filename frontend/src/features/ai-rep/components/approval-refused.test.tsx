// @vitest-environment jsdom
// A refused approval: the list is read again, the reason is shown, and a draft stays only while it can still be approved.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), approve: vi.fn(), stop: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: vi.fn() }));

import { ApprovalsTab } from "./ApprovalsTab";

const row = (status: string) => ({ id: "e1", leadId: "l1", lead: { id: "l1", name: "Ana Ruiz" }, status, step: 0, emailSteps: 2, pendingDraft: { subject: "Hello", bodyText: "Body" } });
const page = (status: string) => async ({ status: asked }: { status: string }) => ({ items: asked === status ? [row(status)] : [], nextCursor: null });
const refusal = (message: string) => ({ response: { data: { message } } });

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const approveButton = () => [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Approve and send") as HTMLButtonElement | undefined;
async function render() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(["ai-rep", "lead", "l1"], {});
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ApprovalsTab /></MemoryRouter></QueryClientProvider>));
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockImplementation(page("PENDING_APPROVAL"));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("a refused approval", () => {
  it("removes the draft when the run was stopped, says why, and marks the lead for reading again", async () => {
    api.approve.mockImplementation(async () => {
      api.list.mockImplementation(async () => ({ items: [], nextCursor: null }));
      throw refusal("Cannot send: A meeting or call with this lead is coming up");
    });
    await render();
    await act(async () => approveButton()!.click());
    await flush();
    expect(approveButton()).toBeUndefined();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Cannot send: A meeting or call with this lead is coming up" }));
    expect(client.getQueryState(["ai-rep", "lead", "l1"])?.isInvalidated).toBe(true);
  });

  it("keeps the draft when it can be tried again later", async () => {
    api.approve.mockRejectedValue(refusal("Cannot send right now: outside sending hours."));
    await render();
    await act(async () => approveButton()!.click());
    await flush();
    expect(api.list.mock.calls.length).toBeGreaterThan(2);
    expect(approveButton()).toBeDefined();
  });

  it("does not offer a stopped run for approval even if it comes back in a list", async () => {
    api.list.mockImplementation(async () => ({ items: [row("STOPPED")], nextCursor: null }));
    await render();
    expect(approveButton()).toBeUndefined();
  });
});
