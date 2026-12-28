// @vitest-environment jsdom
// From lead to client: the settings card (each switch saves at once, contacting people is asked first), the research panel
// on the lead page, and the new names and knowledge fields.
import type { ReactNode } from "react";
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepSettings } from "../types";

const api = vi.hoisted(() => ({ updateSettings: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ confirmDialog: confirm }));

import { LeadToClientSettings } from "./LeadToClientSettings";
import { LeadResearch } from "./LeadResearch";
import { cleanKnowledge, eventLabel, nextActionName, outcomeLabel } from "../ai-rep-format";

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const render = async (node: ReactNode) => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  await flush();
};
const show = (over: Partial<AiRepSettings> = {}, readOnly = false) =>
  render(<LeadToClientSettings settings={{ callsEnabled: false, convertMode: "OFF", ...over } as AiRepSettings} readOnly={readOnly} />);
const press = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy();
  await act(async () => (element as HTMLElement).click());
  await flush();
};
const toggle = (name: string) => host.querySelector(`[role="switch"][aria-label="${name}"]`);
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name);

beforeEach(() => {
  api.updateSettings.mockReset().mockResolvedValue({});
  confirm.mockReset().mockResolvedValue(true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("From lead to client settings", () => {
  it("saves one switch at once, and asks first only when it starts contacting people", async () => {
    await show();
    await press(toggle("Research each lead first"));
    expect(confirm).not.toHaveBeenCalled();
    expect(api.updateSettings).toHaveBeenLastCalledWith({ researchEnabled: true });
    await press(toggle("Go on after a call"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.updateSettings).toHaveBeenLastCalledWith({ continueAfterCallEnabled: true });
  });

  it("full autopilot asks first, and says when meetings cannot be booked", async () => {
    await show();
    await press(toggle("Full autopilot"));
    expect(confirm.mock.calls[0][0]).toContain("without asking you");
    expect(api.updateSettings).toHaveBeenLastCalledWith({ fullAutopilot: true });
    await show({ fullAutopilot: true });
    expect(host.textContent).toContain("Meeting booking is off");
    await show({ fullAutopilot: true, bookingEnabled: true });
    expect(host.textContent).not.toContain("Meeting booking is off");
    await press(toggle("Full autopilot"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.updateSettings).toHaveBeenLastCalledWith({ fullAutopilot: false });
  });

  it("does nothing when the question is answered with no", async () => {
    confirm.mockResolvedValue(false);
    await show();
    await press(toggle("Follow up after meetings and ask for feedback"));
    await press(button("Automatic"));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.updateSettings).not.toHaveBeenCalled();
  });

  it("saves how a client is made, and the address", async () => {
    await show();
    await press(button("Ask me"));
    expect(api.updateSettings).toHaveBeenLastCalledWith({ convertMode: "ASK" });
    const input = host.querySelector("input.input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " 12 King Street ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(button("Save address"));
    expect(api.updateSettings).toHaveBeenLastCalledWith({ senderAddress: "12 King Street" });
  });

  it("the address switch is off until switched on, a missing address is shown, and the recording switch is not offered yet", async () => {
    await show();
    expect(host.textContent).not.toContain("AI emails are waiting");
    expect(toggle("Say that the call may be recorded")).toBeNull();
    expect(toggle("No AI emails without a business address")?.getAttribute("aria-checked")).toBe("false");
    await press(toggle("No AI emails without a business address"));
    expect(api.updateSettings).toHaveBeenLastCalledWith({ requireSenderAddress: true });
    await show({ requireSenderAddress: true, senderAddress: null });
    expect(host.textContent).toContain("AI emails are waiting");
  });

  it("warns when calls are on without the consent rule, and a reader can change nothing", async () => {
    await show({ callsEnabled: true }, true);
    expect(host.textContent).toContain("without recorded consent");
    await press(toggle("Research each lead first"));
    expect(api.updateSettings).not.toHaveBeenCalled();
  });
});

describe("research on the lead page", () => {
  it("shows the plan, and links only to web addresses", async () => {
    await render(<LeadResearch research={{ status: "DONE", summary: "A clinic", facts: [{ fact: "Books by phone", source: "https://clinic.test/" }, { fact: "Odd", source: "javascript:alert(1)" }], guesses: ["Missed calls"], opener: "Hello", points: [], questions: ["How many calls?"], at: "" }} />);
    expect(host.textContent).toContain("A clinic");
    expect([...host.querySelectorAll("a")].map((a) => a.href)).toEqual(["https://clinic.test/"]);
  });
  it("shows nothing before the research", async () => {
    await render(<LeadResearch research={null} />);
    expect(host.innerHTML).toBe("");
  });
});

it("keeps the new knowledge fields and names the new steps", () => {
  const k = { pitch: "p", callToAction: "c", products: [], delivery: " two weeks ", value: " saves calls " };
  expect(cleanKnowledge(k)).toMatchObject({ delivery: "two weeks", value: "saves calls" });
  expect([outcomeLabel("CONVERTED"), eventLabel("AGREED"), nextActionName("AFTER_CALL")]).toEqual(["Became a client", "Said yes", "Next step after the call"]);
});
