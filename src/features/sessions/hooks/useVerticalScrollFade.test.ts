// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVerticalScrollFade } from "./useVerticalScrollFade";

let container: HTMLDivElement;
let root: Root;

function Harness({
  el,
  enabled,
  contentKey,
}: {
  el: HTMLElement | null;
  enabled: boolean;
  contentKey?: unknown;
}) {
  useVerticalScrollFade(el, enabled, contentKey);
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("useVerticalScrollFade", () => {
  it("toggles top and bottom fade attributes only on edges with overflow", () => {
    const scroller = document.createElement("div");
    let scrollHeight = 600;
    let clientHeight = 200;
    let scrollTop = 0;
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => scrollHeight },
      clientHeight: { get: () => clientHeight },
      scrollTop: {
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    container.append(scroller);

    act(() => root.render(createElement(Harness, { el: scroller, enabled: true })));
    expect(scroller.hasAttribute("data-fade-start")).toBe(false);
    expect(scroller.hasAttribute("data-fade-end")).toBe(true);

    scrollTop = 120;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    expect(scroller.hasAttribute("data-fade-start")).toBe(true);
    expect(scroller.hasAttribute("data-fade-end")).toBe(true);

    scrollTop = 400;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    expect(scroller.hasAttribute("data-fade-start")).toBe(true);
    expect(scroller.hasAttribute("data-fade-end")).toBe(false);

    scrollHeight = 180;
    scrollTop = 0;
    act(() => root.render(createElement(Harness, { el: scroller, enabled: true, contentKey: 2 })));
    expect(scroller.hasAttribute("data-fade-start")).toBe(false);
    expect(scroller.hasAttribute("data-fade-end")).toBe(false);
  });

  it("stops wheel propagation while the container can absorb the scroll and clears attributes when disabled", () => {
    const parent = document.createElement("div");
    const scroller = document.createElement("div");
    let scrollTop = 100;
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => 500 },
      clientHeight: { get: () => 200 },
      scrollTop: {
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    parent.append(scroller);
    container.append(parent);

    const parentWheel = vi.fn();
    parent.addEventListener("wheel", parentWheel);

    act(() => root.render(createElement(Harness, { el: scroller, enabled: true })));
    act(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -20, bubbles: true })));
    expect(parentWheel).not.toHaveBeenCalled();

    // At the top edge, upward wheel passes through to the outer scroller.
    scrollTop = 0;
    act(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -20, bubbles: true })));
    expect(parentWheel).toHaveBeenCalledTimes(1);

    act(() => root.render(createElement(Harness, { el: scroller, enabled: false })));
    expect(scroller.hasAttribute("data-fade-start")).toBe(false);
    expect(scroller.hasAttribute("data-fade-end")).toBe(false);
  });
});
