// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Entry = { target: Element; isIntersecting: boolean };
const observers: FakeIntersectionObserver[] = [];
class FakeIntersectionObserver {
  readonly observed = new Set<Element>();
  constructor(readonly callback: (entries: Entry[]) => void) {
    observers.push(this);
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
  disconnect() {
    this.observed.clear();
  }
  report(target: Element, isIntersecting: boolean) {
    this.callback([{ target, isIntersecting }]);
  }
}

let observeVisible: typeof import("./observeVisible").observeVisible;
let hidden = false;
const setDocumentHidden = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(async () => {
  vi.resetModules();
  observers.length = 0;
  hidden = false;
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    hidden ? "hidden" : "visible",
  );
  ({ observeVisible } = await import("./observeVisible"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reports a hidden document and the return", () => {
  const element = document.createElement("div");
  const listener = vi.fn();
  const stop = observeVisible(element, listener);
  observers[0].report(element, true);
  // Visible is assumed, so the first observation of a visible element says nothing.
  expect(listener).not.toHaveBeenCalled();
  setDocumentHidden(true);
  expect(listener).toHaveBeenLastCalledWith(false);
  setDocumentHidden(false);
  expect(listener).toHaveBeenLastCalledWith(true);
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
  setDocumentHidden(true);
  expect(listener).toHaveBeenCalledTimes(2);
});

it("reports an element that stops intersecting, as one under a display: none tab does", () => {
  const element = document.createElement("div");
  const listener = vi.fn();
  observeVisible(element, listener);
  observers[0].report(element, false);
  expect(listener).toHaveBeenLastCalledWith(false);
  // A shown document does not bring a hidden element back on its own.
  setDocumentHidden(true);
  setDocumentHidden(false);
  expect(listener).toHaveBeenCalledTimes(1);
  observers[0].report(element, true);
  expect(listener).toHaveBeenLastCalledWith(true);
});

it("tells a late subscriber the known state and lets the observer go with the last one", async () => {
  const element = document.createElement("div");
  const first = observeVisible(element, vi.fn());
  observers[0].report(element, false);
  const late = vi.fn();
  const second = observeVisible(element, late);
  await Promise.resolve();
  expect(late).toHaveBeenCalledExactlyOnceWith(false);
  expect(observers).toHaveLength(1);
  first();
  expect(observers[0].observed.has(element)).toBe(true);
  second();
  expect(observers[0].observed.size).toBe(0);
});
