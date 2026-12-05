// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TabDirtyDot, TabLabel } from "./TabLabel";

it("fades only real overflow, remeasures resize/rename and disconnects observers", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let width = 100;
  let textWidth = 80;
  const widthReads = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(() => textWidth);
  const observers: {
    callback: ResizeObserverCallback;
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: ResizeObserverCallback) {
        observers.push({
          callback,
          observe: this.observe,
          disconnect: this.disconnect,
        });
      }
    },
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(createElement(TabLabel, null, "Short")));
    const label = container.querySelector("span")!;
    expect(widthReads).not.toHaveBeenCalled();
    expect(label.hasAttribute("data-overflow")).toBe(false);
    expect(observers[0].observe).toHaveBeenCalledWith(label);
    textWidth = 150;
    const deliver = () =>
      observers
        .at(-1)!
        .callback([{ target: label } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    act(deliver);
    expect(label.getAttribute("data-overflow")).toBe("true");
    width = 200;
    act(deliver);
    expect(label.hasAttribute("data-overflow")).toBe(false);
    width = 100;
    textWidth = 160;
    act(() => root.render(createElement(TabLabel, null, "A longer renamed tab")));
    expect(observers).toHaveLength(2);
    expect(observers[1].observe).toHaveBeenCalledWith(label);
    act(deliver);
    expect(label.getAttribute("data-overflow")).toBe("true");
    act(() => root.render(null));
    expect(observers.at(-1)!.disconnect).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("keeps clipped text accessible without native titles, preserves the extension and names the dirty mark", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let textWidth = 80;
  let notify: ResizeObserverCallback;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => 100);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(() => textWidth);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        notify = callback;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(createElement(TabLabel, { title: true }, "Quarterly-report.final.tsx")));
    expect(container.querySelector("span")!.hasAttribute("title")).toBe(false);
    textWidth = 140;
    act(() =>
      root.render(createElement(TabLabel, { title: true }, "Quarterly-report.final.v2.tsx")),
    );
    act(() =>
      notify(
        [{ target: container.querySelector("span")! } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      ),
    );
    expect(container.querySelector("span")!.hasAttribute("title")).toBe(false);
    expect(container.querySelector("span")!.textContent).toBe("Quarterly-report.final.v2.tsx");
    expect(container.querySelector("span")!.getAttribute("data-overflow")).toBe("true");
    act(() =>
      root.render(
        createElement(
          TabLabel,
          { truncate: "middle", tail: 9 },
          "A-very-long-component-name.test.tsx",
        ),
      ),
    );
    const middle = container.querySelector("[data-middle-truncate]")!;
    expect(middle.classList.contains("tab-label")).toBe(true);
    expect(middle.hasAttribute("title")).toBe(false);
    expect(middle.lastElementChild!.textContent).toBe(".test.tsx");
    act(() => root.render(createElement(TabDirtyDot)));
    const dot = container.querySelector("span")!;
    expect(dot.getAttribute("role")).toBe("img");
    expect(dot.getAttribute("aria-label")).toBe("Unsaved changes");
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
