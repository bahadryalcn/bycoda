// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The real window visibility chain (`subscribeWindowVisible` through the decorative motion
// store) and the real paced frame scheduler; only the native window and the display are faked.
const native = vi.hoisted(() => ({
  state: { visible: true, minimized: false, focused: true },
  listeners: new Set<() => void>(),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("../../../../platform/tauri/windowState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/tauri/windowState")>()),
  getWindowState: () => native.state,
  refreshWindowState: async () => native.state,
  subscribeWindowState: (listener: () => void) => {
    native.listeners.add(listener);
    return () => native.listeners.delete(listener);
  },
}));
vi.mock("../../../settings/public/decorativeMotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../settings/public/decorativeMotion")>()),
  useAudioFeedbackMotionEnabled: () => true,
  usePrefersReducedMotion: () => false,
}));
vi.mock("../../../../shared/lib/observeResize", () => ({ observeResize: () => () => {} }));

import { VoiceCallScene } from "./VoiceCallScene";

const level = { current: 0 };
let host: HTMLDivElement;
let root: Root;
let frames: Map<number, FrameRequestCallback>;
let paints: number;
let hidden: boolean;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  frames = new Map();
  paints = 0;
  hidden = false;
  native.state = { visible: true, minimized: false, focused: true };
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => frames.delete(frame));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    hidden ? "hidden" : "visible",
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 200, 200),
  );
  // Every other drawing call answers with this same inert context.
  const context: object = new Proxy(
    {
      clearRect() {
        paints++;
      },
      getImageData: () => ({ data: [90, 140, 220, 255] }),
    },
    {
      get: (target, key) =>
        (target as Record<PropertyKey, unknown>)[key] ??
        (key === "then" ? undefined : () => context),
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Runs a 120 Hz display for `seconds`: timers advance, then due frames run. */
function play(seconds: number) {
  const before = paints;
  for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 1000 / 120) {
    act(() => vi.advanceTimersByTime(1000 / 120));
    const due = [...frames.values()];
    frames.clear();
    act(() => due.forEach((callback) => callback(performance.now())));
  }
  return paints - before;
}
const animating = () => host.querySelector("canvas")!.dataset.animating === "true";
const nativeChange = () => act(() => native.listeners.forEach((listener) => listener()));
const visibility = () => act(() => void document.dispatchEvent(new Event("visibilitychange")));

it("stops the paced call art loop while the window is minimized or hidden, and resumes it", () => {
  act(() => root.render(createElement(VoiceCallScene, { state: "off", level })));
  expect(animating()).toBe(true);
  // The idle wave paints at its slow rate, so a paced wait is pending on a timer between paints.
  expect(play(1)).toBeGreaterThan(10);
  expect(vi.getTimerCount()).toBeGreaterThan(0);

  native.state = { ...native.state, minimized: true };
  nativeChange();
  expect(animating()).toBe(false);
  expect(play(1)).toBe(0);
  native.state = { ...native.state, minimized: false };
  nativeChange();
  expect(animating()).toBe(true);
  expect(play(1)).toBeGreaterThan(10);

  native.state = { ...native.state, visible: false };
  nativeChange();
  expect(play(1)).toBe(0);
  native.state = { ...native.state, visible: true };
  nativeChange();
  expect(play(1)).toBeGreaterThan(10);

  hidden = true;
  visibility();
  expect(animating()).toBe(false);
  expect(play(1)).toBe(0);
  hidden = false;
  visibility();
  expect(animating()).toBe(true);
  expect(play(1)).toBeGreaterThan(10);
});
