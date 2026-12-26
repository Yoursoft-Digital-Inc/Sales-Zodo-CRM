// @vitest-environment jsdom
// The "create" shortcut never flips a setting or changes a view, does nothing on pages that create nothing, and the top
// bar hides its Create button on those pages only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeCopy } from "@/components/shell/route-actions";
import { triggerCreateUiAction } from "./app-shortcuts";

const clicked: string[] = [];
function page(path: string, html: string) {
  window.history.replaceState(null, "", path);
  document.body.innerHTML = html;
  document.body.querySelectorAll<HTMLElement>("button, a, label, [role]").forEach((el) => el.addEventListener("click", () => clicked.push(el.id)));
}

beforeEach(() => {
  clicked.length = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 10, height: 10 } as DOMRect);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the create shortcut", () => {
  it("skips switches, checkboxes, radios, tabs and their labels, and clicks the real create button", async () => {
    page("/contacts", `
      <button id="switch" role="switch" aria-label="Assign new leads automatically"></button>
      <button id="check" role="checkbox">Add all</button>
      <button id="radio" role="radio">New only</button>
      <button id="tab" role="tab">New</button>
      <label id="label" for="box">Add to list</label><input id="box" type="checkbox" />
      <label id="wrap"><input type="radio" />Create later</label>
      <button id="real">Add contact</button>`);
    expect(await triggerCreateUiAction()).toBe(true);
    expect(clicked).toEqual(["real"]);
  });

  it("with only settings on the page, finds nothing to click", async () => {
    page("/settings", `<button id="switch" role="switch" aria-label="Create a copy"></button>`);
    expect(await triggerCreateUiAction()).toBe(false);
    expect(clicked).toEqual([]);
  });

  for (const path of ["/ai/sales-rep", "/booking-pages"]) {
    it(`does nothing on ${path}`, async () => {
      page(path, `<button id="real">Add contact</button>`);
      expect(await triggerCreateUiAction()).toBe(true);
      expect(clicked).toEqual([]);
    });
  }
});

describe("the top bar's create button", () => {
  it("is hidden on the AI Sales Rep and Meeting Booking pages only", () => {
    expect(routeCopy("/ai/sales-rep")).toMatchObject({ hideAction: true });
    expect(routeCopy("/booking-pages")).toMatchObject({ hideAction: true });
    expect(routeCopy("/leads")).toMatchObject({ action: "Add Lead" });
    expect(routeCopy("/ai/sales-assistant")).toMatchObject({ action: "New Conversation" });
    expect(routeCopy("/some-other-page")).toMatchObject({ action: "Create" });
    expect(routeCopy("/some-other-page")).not.toHaveProperty("hideAction");
  });
});
