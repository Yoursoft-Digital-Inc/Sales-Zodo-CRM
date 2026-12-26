// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary, isOldVersionError } from "./ErrorBoundary";
import { ScrollMemory } from "./ScrollMemory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("shows a retry instead of a blank page, and recovers", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let broken = true;
    const Page = () => { if (broken) throw new Error("boom"); return <p>Deals</p>; };
    act(() => root.render(<><nav>Menu</nav><ErrorBoundary resetKey="/deals"><Page /></ErrorBoundary></>));
    expect(host.textContent).toContain("Menu");
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    broken = false;
    act(() => host.querySelector("button")!.click());
    expect(host.textContent).toContain("Deals");
  });

  it("clears by itself when another page is opened", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Broken = () => { throw new Error("boom"); };
    act(() => root.render(<ErrorBoundary resetKey="/a"><Broken /></ErrorBoundary>));
    act(() => root.render(<ErrorBoundary resetKey="/b"><p>Leads</p></ErrorBoundary>));
    expect(host.textContent).toBe("Leads");
  });

  it("recognises a page file from an older version", () => {
    expect(isOldVersionError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Deals-abc.js"))).toBe(true);
    expect(isOldVersionError(new Error("Cannot read properties of undefined"))).toBe(false);
  });
});

describe("ScrollMemory", () => {
  it("opens new pages at the top, returns to the old place on Back, and ignores filter changes", async () => {
    let y = 0;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(((options: ScrollToOptions) => { y = options.top ?? 0; }) as never);
    let go!: ReturnType<typeof useNavigate>;
    const Probe = () => { go = useNavigate(); return null; };
    act(() => root.render(<MemoryRouter initialEntries={["/leads"]}><ScrollMemory /><Probe /></MemoryRouter>));
    const scroll = (top: number) => { y = top; window.dispatchEvent(new Event("scroll")); };

    scroll(700);
    scrollTo.mockClear();
    await act(async () => { await go("/leads?status=NEW"); });
    expect(scrollTo).not.toHaveBeenCalled();
    scroll(900);

    await act(async () => { await go("/leads/1"); });
    expect(y).toBe(0);
    await act(async () => { await go(-1); });
    expect(y).toBe(900);
  });
});
