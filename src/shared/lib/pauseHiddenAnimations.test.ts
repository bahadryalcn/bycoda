// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const shown = new Map<Element, (visible: boolean) => void>();
vi.mock("./observeVisible", () => ({
  observeVisible: (element: Element, listener: (visible: boolean) => void) => {
    shown.set(element, listener);
    return () => shown.delete(element);
  },
}));

const { pauseHiddenAnimations } = await import("./pauseHiddenAnimations");
let stop: () => void;

beforeEach(() => {
  stop = pauseHiddenAnimations();
});
afterEach(() => {
  stop();
  shown.clear();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function element(parent: Element = document.body, size = 10) {
  const node = document.createElement("span");
  node.getBoundingClientRect = () => ({ width: size, height: size }) as DOMRect;
  parent.append(node);
  return node;
}
function start(target: Element, iterations: string) {
  vi.spyOn(window, "getComputedStyle").mockReturnValue({
    animationName: "enter, spin",
    animationIterationCount: `1, ${iterations}`,
  } as CSSStyleDeclaration);
  const event = new Event("animationstart", { bubbles: true });
  Object.assign(event, { animationName: "spin", pseudoElement: "" });
  target.dispatchEvent(event);
  vi.restoreAllMocks();
}

it("pauses an endless animation while unseen and resumes it", () => {
  const spinner = element();
  start(spinner, "infinite");
  shown.get(spinner)!(false);
  expect(spinner.hasAttribute("data-animation-hidden")).toBe(true);
  shown.get(spinner)!(true);
  expect(spinner.hasAttribute("data-animation-hidden")).toBe(false);
});

it("leaves a single play alone", () => {
  start(element(), "1");
  expect(shown.size).toBe(0);
});

it("pauses a repeated wait such as the twelve-sweep progress loop", () => {
  const bar = element();
  start(bar, "12");
  shown.get(bar)!(false);
  expect(bar.hasAttribute("data-animation-hidden")).toBe(true);
});

it("watches the still box around a sweep or a box with no size", () => {
  const clip = element();
  const band = element(clip);
  band.getAnimations = () => [
    { effect: { getKeyframes: () => [{ transform: "translateX(100%)" }] } } as unknown as Animation,
  ];
  start(band, "infinite");
  expect([...shown.keys()]).toEqual([clip]);
  shown.get(clip)!(false);
  expect(band.hasAttribute("data-animation-hidden")).toBe(true);

  const scroller = element();
  start(element(scroller, 0), "infinite");
  expect(shown.has(scroller)).toBe(true);
});

it("lets go of removed elements and resumes everything when stopped", () => {
  const gone = element();
  start(gone, "infinite");
  gone.remove();
  const kept = element();
  start(kept, "infinite");
  expect(shown.has(gone)).toBe(false);
  shown.get(kept)!(false);
  stop();
  expect(kept.hasAttribute("data-animation-hidden")).toBe(false);
  expect(shown.size).toBe(0);
});
