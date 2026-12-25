// @vitest-environment jsdom
// QA round 10, Phase 4 D4 screens: the Knowledge form keeps unsaved typing when a question is answered (G5), deleted
// FAQs stay deleted, and the loading and report states (S2).
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRepKnowledge } from "../types";

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn(), gaps: vi.fn(), answerGap: vi.fn(), dismissGap: vi.fn(), restoreGap: vi.fn() }));
vi.mock("../services/ai-rep-service", () => ({ aiRepApi: api }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/usePermissionAccess", () => ({ usePermissionSnapshot: () => ({ isOwnerOrAdmin: true, permissions: [] }), useCanPerformAction: () => true }));

import { KnowledgeTab } from "./KnowledgeTab";
import { keepTyping } from "./keep-typing";

const faq = (question: string, answer = "a") => ({ question, answer });
const knowledge: AiRepKnowledge = { pitch: "We sell pumps", callToAction: "A short call", products: [{ name: "Pump", description: "" }], faqs: [faq("One?"), faq("Two?")] };
const response = (k: AiRepKnowledge) => ({ settings: { knowledge: k, knowledgeGapsEnabled: true }, knowledgeReady: true, aiConfigured: true, suggestedProducts: [] });
const gap = { id: "g1", question: "Do you ship to Peru?", status: "OPEN", timesAsked: 1, leadCount: 1, askedAgain: false, firstAskedAt: "2026-12-01T10:00:00Z", lastAskedAt: "2026-12-20T10:00:00Z", closedAt: null, leads: [] };

let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function render(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  await flush();
}
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label) as HTMLButtonElement;
const click = async (el: HTMLElement) => { await act(async () => el.click()); await flush(); };
const input = (label: string) => document.body.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
const answerBox = () => [...document.body.querySelectorAll("label.field")].find((l) => l.querySelector(".field-label")?.textContent === "Your answer")!.querySelector("textarea")!;
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getSettings.mockResolvedValue(response(knowledge));
  api.updateSettings.mockResolvedValue({ settings: { knowledge }, knowledgeReady: true });
  api.gaps.mockResolvedValue({ enabled: true, items: [gap], total: 1 });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

async function answer(stored: AiRepKnowledge) {
  api.answerGap.mockImplementation(async () => { api.getSettings.mockResolvedValue(response(stored)); return { gap }; });
  await click(button("Answer: Do you ship to Peru?"));
  await type(answerBox(), "Yes.");
  await click(button("Save answer"));
}

describe("G5: unsaved FAQ edits survive answering a question", () => {
  it("keeps an edit, a deletion and a new row, and Save sends them with the answered one", async () => {
    await render(<KnowledgeTab />);
    await type(input("Answer 2"), "typed");
    await click(button("Remove question 1"));
    await answer({ ...knowledge, faqs: [...knowledge.faqs!, faq("Peru?", "Yes.")] });
    await click(button("Save knowledge"));
    const sent = api.updateSettings.mock.calls[0][0];
    expect(sent.knowledge.faqs).toEqual([faq("Two?", "typed"), faq("Peru?", "Yes.")]);
    expect(sent.knowledgeFaqsSeen).toEqual(["One?", "Two?", "Peru?"]);
  });
});

describe("an FAQ somebody else deleted", () => {
  it("does not come back into a form that edited a different FAQ", () => {
    const typed = { ...knowledge, faqs: [faq("One?", "typed"), faq("Two?")] };
    const next = { ...knowledge, faqs: [faq("One?")] }; // "Two?" deleted by another admin
    expect(keepTyping(typed, knowledge, next).faqs).toEqual([faq("One?", "typed")]);
  });
});

describe("loading state", () => {
  it("says it is loading the questions", async () => {
    api.gaps.mockReturnValue(new Promise(() => undefined));
    await render(<KnowledgeTab />);
    expect(document.body.textContent).toContain("Loading questions");
  });
});
