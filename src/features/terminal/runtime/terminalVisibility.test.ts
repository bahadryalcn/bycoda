// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { createTerminalVisibility } from "./terminalVisibility";

afterEach(() => vi.unstubAllGlobals());

it("coalesces duplicate visibility notifications and preserves the pending redraw", () => {
  let intersect: IntersectionObserverCallback = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const writes: (() => void)[] = [];
  const term = {
    write: (_: string, complete: () => void) => writes.push(complete),
    refresh: vi.fn(),
    rows: 24,
  };
  const applySize = vi.fn();
  const setOutputVisible = vi.fn();
  const reportPtyVisibility = vi.fn();
  const loadWebgl = vi.fn(async () => {});
  const visibility = createTerminalVisibility({
    term: term as unknown as Terminal,
    host: document.createElement("div"),
    applySize,
    setOutputVisible,
    reportPtyVisibility,
    applyThemeIfStale: vi.fn(),
    loadWebgl,
    dropWebgl: vi.fn(),
    onScreen: vi.fn(),
  });
  const show = (isIntersecting: boolean) =>
    intersect([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);

  try {
    visibility.start();
    show(true);
    document.dispatchEvent(new Event("visibilitychange"));
    show(true);
    expect(writes).toHaveLength(1);
    writes.shift()!();
    expect(term.refresh).toHaveBeenCalledExactlyOnceWith(0, 23);
    expect(loadWebgl).toHaveBeenCalledTimes(1);
    expect(applySize).toHaveBeenCalledTimes(2);

    show(false);
    show(false);
    show(true);
    expect(setOutputVisible.mock.calls).toEqual([[false], [true], [false], [true]]);
    expect(reportPtyVisibility).toHaveBeenCalledTimes(4);
    expect(writes).toHaveLength(1);
    show(false);
    writes.shift()!();
    expect(loadWebgl).toHaveBeenCalledTimes(1);
  } finally {
    visibility.dispose();
  }
});
