// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useClampOverflow } from "./useClampOverflow";

const resize = vi.hoisted(() => ({ observe: vi.fn(), disconnect: vi.fn() }));
vi.mock("../../../shared/lib/observeResize", () => ({ observeResize: resize.observe }));

it("remeasures changed text without replacing the observer on the same element", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", undefined);
  resize.observe.mockClear();
  resize.disconnect.mockClear();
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

it("waits for the shared resize delivery instead of forcing layout for every mounted message", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {});
  const measures = vi.fn(() => 80);
  const deliveries: Array<() => void> = [];
  resize.observe.mockImplementation((_element, measure) => {
    deliveries.push(measure);
    return () => {};
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe({ text }: { text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const clipped = useClampOverflow(ref, true, false, text);
    return createElement("div", {
      ref: (node: HTMLDivElement | null) => {
        ref.current = node;
        if (node)
          Object.defineProperty(node, "scrollHeight", { configurable: true, get: measures });
      },
      "data-clipped": clipped,
    });
  }
  try {
    act(() =>
      root.render(
        Array.from({ length: 40 }, (_, key) => createElement(Probe, { key, text: "long" })),
      ),
    );
    expect(measures).not.toHaveBeenCalled();
    expect(deliveries).toHaveLength(40);
    act(() => deliveries.forEach((deliver) => deliver()));
    expect(host.querySelectorAll('[data-clipped="true"]')).toHaveLength(40);
    measures.mockReturnValue(0);
    act(() => root.render([createElement(Probe, { key: 0, text: "short" })]));
    expect(host.firstElementChild?.getAttribute("data-clipped")).toBe("false");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
