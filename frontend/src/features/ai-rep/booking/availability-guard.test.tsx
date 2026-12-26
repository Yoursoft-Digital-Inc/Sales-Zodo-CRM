// @vitest-environment jsdom
// Leaving Meeting Booking, Hours and link, with unsaved hours asks first.
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Link } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const availability = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
vi.mock("./booking-service", async (original) => ({ ...(await original<object>()), bookingApi: { availability } }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: confirm }));

import { AvailabilityForm } from "./AvailabilityForm";

const stored = { enabled: true, timezone: "America/Toronto", workingDays: [1, 2], startTime: "09:00", endTime: "17:00", meetingMinutes: 30, bufferMinutes: 0, minNoticeHours: 4, maxDaysAhead: 14, meetingTitle: "Intro call", link: "https://example.com/book/x" };

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const click = async (el: Element) => { await act(async () => (el as HTMLElement).click()); await flush(); };
const elsewhere = () => host.querySelector('a[href="/leads"]') as HTMLAnchorElement;

beforeEach(async () => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/booking-pages?tab=availability");
  availability.mockResolvedValue({ availability: stored, bookingEnabled: true, own: true, canManageTeam: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><BrowserRouter><Link to="/leads">Leads</Link><AvailabilityForm /></BrowserRouter></QueryClientProvider>));
  await flush();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("unsaved booking hours", () => {
  it("does not ask when nothing was changed", async () => {
    await click(elsewhere());
    expect(confirm).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/leads");
  });

  it("asks before a link throws the typing away; keeping stays on the page", async () => {
    const name = [...host.querySelectorAll("input")].find((i) => i.value === "Intro call") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Site visit");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    confirm.mockResolvedValue(false);
    await click(elsewhere());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/booking-pages");
    expect(name.value).toBe("Site visit");
  });
});
