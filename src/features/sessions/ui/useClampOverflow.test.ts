// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useClampOverflow } from "./useClampOverflow";

const resize = vi.hoisted(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
vi.mock("../../../shared/lib/observeResize", () => ({ observeResize: resize.observe }));

it("remeasures changed text without replacing the observer on the same element", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resize.observe.mockReturnValue(resize.disconnect);
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe({ text, layoutKey }: { text: string; layoutKey: number }) {
    const ref = useRef<HTMLDivElement>(null);
    const overflows = useClampOverflow(ref, true, false, text, layoutKey);
    return createElement("div", {
      key: layoutKey,
      ref: (element: HTMLDivElement | null) => {
        ref.current = element;
        if (!element) return;
        Object.defineProperties(element, {
          scrollHeight: { configurable: true, get: () => text.length * 20 },
          clientHeight: { configurable: true, get: () => 30 },
        });
      },
      "data-overflows": overflows,
    });
  }
  const render = (text: string, layoutKey: number) =>
    act(() => root.render(createElement(Probe, { text, layoutKey })));
  try {
    render("a", 1);
    expect(host.firstElementChild?.getAttribute("data-overflows")).toBe("false");
    render("long", 1);
    expect(host.firstElementChild?.getAttribute("data-overflows")).toBe("true");
    expect(resize.observe).toHaveBeenCalledOnce();
    expect(resize.disconnect).not.toHaveBeenCalled();
    render("b", 2);
    expect(host.firstElementChild?.getAttribute("data-overflows")).toBe("false");
    expect(resize.observe).toHaveBeenCalledTimes(2);
    expect(resize.disconnect).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(resize.disconnect).toHaveBeenCalledTimes(2);
});
