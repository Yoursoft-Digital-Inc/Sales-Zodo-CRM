// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrowingList } from "./GrowingList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows = Array.from({ length: 100 }, (_, i) => `row ${i}`);
let host: HTMLDivElement;
let root: Root;
const draw = () => act(() => root.render(<GrowingList items={rows}>{(row) => <p key={row}>{row}</p>}</GrowingList>));
const shown = () => host.querySelectorAll("p").length;

beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("GrowingList", () => {
  it("draws 40 rows, then 40 more each time the end is reached, until all are shown", () => {
    let reachEnd = () => {};
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { reachEnd = () => callback([{ isIntersecting: true }]); }
      observe() {}
      disconnect() {}
    });
    draw();
    expect(shown()).toBe(40);
    act(() => reachEnd());
    expect(shown()).toBe(80);
    act(() => reachEnd());
    expect(shown()).toBe(100);
  });

  it("draws everything where the browser cannot watch the end", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    draw();
    expect(shown()).toBe(100);
  });
});
