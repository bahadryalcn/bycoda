// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginResizeGesture } from "../../../shared/lib/resizeGesture";
import { LiveBackgroundCanvas } from "./LiveBackgroundCanvas";

const state = vi.hoisted(() => ({
  enabled: true,
  reduced: false,
  windowVisible: true,
  awake: false,
  listeners: new Set<() => void>(),
  draw: vi.fn(),
  dispose: vi.fn(),
  create: vi.fn(),
}));
vi.mock("../model/decorativeMotion", () => ({
  backgroundPlaybackEnabled: () => state.enabled,
  prefersReducedMotion: () => state.reduced,
  backgroundMotionVisible: () => state.windowVisible,
  subscribeDecorativeMotion: (fn: () => void) => {
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  },
}));
vi.mock("./live-background", () => ({
  CLOSED_SIGNAL: { presence: 0 },
  createLiveSignalDriver: () => ({ update: () => ({}), awake: () => state.awake }),
  createLiveBackgroundScene: (...args: unknown[]) => {
    state.create(...args);
    return { resize: vi.fn(), draw: state.draw, dispose: state.dispose };
  },
}));
let root: Root, container: HTMLDivElement;
let intersection: (entries: Array<{ isIntersecting: boolean }>) => void;
let resized: (entries: Array<{ target: Element }>) => void;
let raf: ReturnType<typeof vi.fn>, cancel: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.enabled = true;
  state.windowVisible = true;
  state.listeners.clear();
  vi.clearAllMocks();
  raf = vi.fn(() => 42);
  cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(fn: typeof intersection) {
        intersection = fn;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(fn: typeof resized) {
        resized = fn;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 400,
    height: 300,
  } as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    getImageData: () => ({ data: [1, 2, 3, 255] }),
  } as unknown as CanvasRenderingContext2D);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const render = (active = true) =>
  act(() =>
    root.render(
      createElement(LiveBackgroundCanvas, { effect: "latent-face", intensity: 0.4, active }),
    ),
  );
const intersect = (value: boolean) => act(() => intersection([{ isIntersecting: value }]));

it.each([false, true])(
  "paints a frozen %s demo without starting a loop or changing rest",
  (demoSpeech) => {
    act(() =>
      root.render(
        createElement(LiveBackgroundCanvas, {
          effect: "ascii-mask",
          intensity: 0.4,
          still: true,
          demoSpeech,
        }),
      ),
    );
    expect(state.draw).toHaveBeenCalledOnce();
    expect(state.draw.mock.calls[0][3]).toEqual({ presence: demoSpeech ? 1 : 0 });
    expect(state.dispose).toHaveBeenCalledOnce();
    expect(raf).not.toHaveBeenCalled();
    expect(
      container.querySelector<HTMLElement>("[data-live-background-scene]")?.style.opacity,
    ).toBe("0.4");
  },
);

it("runs only the visible active panel and retains its last frame and scene across pauses", () => {
  render();
  expect(raf).not.toHaveBeenCalled();
  intersect(true);
  expect(raf).toHaveBeenCalledOnce();
  const paints = state.draw.mock.calls.length;
  render(false);
  expect(cancel).toHaveBeenCalledWith(42);
  expect(state.draw).toHaveBeenCalledTimes(paints);
  expect(state.dispose).not.toHaveBeenCalled();
  render(true);
  expect(raf).toHaveBeenCalledTimes(2);
  intersect(false);
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(state.create).toHaveBeenCalledOnce();
});

it("stops immediately through the central gate without repainting, and cleans subscriptions", () => {
  render();
  intersect(true);
  const paints = state.draw.mock.calls.length;
  state.enabled = false;
  act(() => state.listeners.forEach((fn) => fn()));
  expect(cancel).toHaveBeenCalledWith(42);
  expect(state.draw).toHaveBeenCalledTimes(paints);
  state.enabled = true;
  act(() => state.listeners.forEach((fn) => fn()));
  expect(raf).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  expect(state.listeners.size).toBe(0);
  expect(state.dispose).toHaveBeenCalledOnce();
});

it.each([
  [false, 1],
  [true, 0],
])("plays an unapplied design with saved motion off (reduced motion: %s)", (reduced, frames) => {
  state.enabled = false;
  state.reduced = reduced;
  try {
    act(() =>
      root.render(
        createElement(LiveBackgroundCanvas, {
          effect: "latent-face",
          intensity: 0.4,
          demoSpeech: true,
          draft: true,
        }),
      ),
    );
    intersect(true);
    expect(raf).toHaveBeenCalledTimes(frames);
  } finally {
    state.enabled = true;
    state.reduced = false;
  }
});

it("caps painting at 30 fps even on a faster display", () => {
  vi.spyOn(performance, "now").mockReturnValue(100);
  render();
  intersect(true);
  state.draw.mockClear();
  raf.mock.calls[0][0](100);
  vi.advanceTimersByTime(32);
  expect(raf).toHaveBeenCalledOnce();
  expect(state.draw).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(2);
  expect(raf).toHaveBeenCalledTimes(2);
  raf.mock.calls[1][0](134);
  expect(state.draw).toHaveBeenCalledTimes(2);
});

it("pauses while minimized and resumes on restore, keeping the scene", () => {
  render();
  intersect(true);
  expect(raf).toHaveBeenCalledOnce();
  const paints = state.draw.mock.calls.length;
  state.windowVisible = false;
  act(() => state.listeners.forEach((fn) => fn()));
  expect(cancel).toHaveBeenCalledWith(42);
  expect(state.draw).toHaveBeenCalledTimes(paints);
  expect(state.dispose).not.toHaveBeenCalled();
  state.windowVisible = true;
  act(() => state.listeners.forEach((fn) => fn()));
  expect(raf).toHaveBeenCalledTimes(2);
  expect(state.create).toHaveBeenCalledOnce();
});

it("does not start a loop in a window that is already hidden or minimized", () => {
  state.windowVisible = false;
  render();
  intersect(true);
  expect(raf).not.toHaveBeenCalled();
  expect(state.draw).toHaveBeenCalled();
});

it("keeps its drawing buffer through a live resize and fits it once when the resize ends", () => {
  render();
  const canvas = container.querySelector("canvas")!;
  const fitted = canvas.width;
  const paints = state.draw.mock.calls.length;
  const end = beginResizeGesture();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 200,
    height: 300,
  } as DOMRect);
  act(() => resized([{ target: canvas }]));
  act(() => resized([{ target: canvas }]));
  expect(canvas.width).toBe(fitted);
  expect(state.draw).toHaveBeenCalledTimes(paints);
  act(() => end());
  expect(canvas.width).toBe(fitted / 2);
  expect(state.draw).toHaveBeenCalledTimes(paints + 1);
});

it.each([false, true])("bounds full-pane drawing buffers on an 8K display (still=%s)", (still) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 7680,
    height: 4320,
  } as DOMRect);
  act(() =>
    root.render(
      createElement(LiveBackgroundCanvas, {
        effect: "latent-face",
        intensity: 0.4,
        still,
      }),
    ),
  );
  const canvas = container.querySelector("canvas")!;
  expect(canvas.width * canvas.height).toBeLessThan(2_505_000);
  expect(canvas.width / canvas.height).toBeCloseTo(7680 / 4320, 2);
  expect(state.draw).toHaveBeenCalled();
});
