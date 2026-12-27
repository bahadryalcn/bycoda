// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveBackgroundCanvas } from "./LiveBackgroundCanvas";

const state = vi.hoisted(() => ({
  draw: vi.fn(),
  windowVisible: true,
  awake: false,
  listeners: new Set<() => void>(),
}));
vi.mock("../model/decorativeMotion", () => ({
  backgroundPlaybackEnabled: () => true,
  prefersReducedMotion: () => false,
  backgroundMotionVisible: () => state.windowVisible,
  subscribeDecorativeMotion: (fn: () => void) => {
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  },
}));
vi.mock("./live-background", () => ({
  CLOSED_SIGNAL: {},
  createLiveSignalDriver: () => ({
    update: () => ({}),
    awake: () => state.awake,
  }),
  createLiveBackgroundScene: () => ({
    resize: vi.fn(),
    draw: state.draw,
    dispose: vi.fn(),
  }),
}));

const VSYNC_MS = 1000 / 60;
let root: Root;
let container: HTMLDivElement;
let frameQueue: Array<{ id: number; callback: FrameRequestCallback }>;
let nextFrame = 0;
let scheduled = 0;
let clock = 0;

/** Plays `ms` of a 60 Hz display; returns how many frames the canvas asked for. */
function runFor(ms: number): number {
  const before = scheduled;
  for (const end = clock + ms; clock < end;) {
    clock += VSYNC_MS;
    vi.advanceTimersByTime(VSYNC_MS);
    const due = frameQueue;
    frameQueue = [];
    act(() => due.forEach(({ callback }) => callback(clock)));
  }
  return scheduled - before;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.draw.mockClear();
  state.windowVisible = true;
  state.awake = false;
  state.listeners.clear();
  frameQueue = [];
  nextFrame = 0;
  scheduled = 0;
  clock = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++nextFrame;
    scheduled++;
    frameQueue.push({ id, callback });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frameQueue = frameQueue.filter((frame) => frame.id !== id);
  });
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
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

const render = (props: { active?: boolean; speech?: number; activity?: number } = {}) =>
  act(() =>
    root.render(
      createElement(LiveBackgroundCanvas, {
        effect: "latent-face",
        intensity: 0.4,
        active: true,
        speech: -1,
        activity: -1,
        ...props,
      }),
    ),
  );

describe("live background frame loop", () => {
  /** Frames asked for in two seconds of rest: the scene stays alive at 20 fps, never more. */
  const expectRestCadence = () => {
    const frames = runFor(2_000);
    expect(frames).toBeGreaterThanOrEqual(30);
    expect(frames).toBeLessThanOrEqual(42);
  };

  it("keeps an idle scene alive at the rest cadence", () => {
    render();
    runFor(5_000);
    expectRestCadence();
  });

  // perf P1: the loop must slow down again when a reply finishes.
  it("returns to the rest cadence after a streaming reply ends", () => {
    render({ speech: 120, activity: 120 });
    runFor(1_000);
    render({ speech: -1, activity: -1 });
    runFor(5_000);
    expectRestCadence();
  });

  it.each([
    ["a busy turn without new output", { speech: 40, activity: 80 }, { speech: 60, activity: 100 }],
    ["a waiting tool or approval", { speech: -1, activity: 80 }, { speech: -1, activity: 92 }],
  ])("slows down during %s and speeds up for the next chunk", (_name, waiting, next) => {
    render(waiting);
    runFor(5_000);
    expectRestCadence();
    render(next);
    expect(runFor(1_000)).toBeGreaterThan(25);
  });

  it("keeps the reply cadence while a shown scene holds after output stops, then slows", () => {
    state.awake = true;
    render({ speech: 40, activity: 80 });
    runFor(5_000);
    expect(runFor(2_000)).toBeGreaterThan(50);
    state.awake = false;
    runFor(3_000);
    expectRestCadence();
  });

  it("keeps animating while a reply is streaming", () => {
    render({ speech: 40, activity: 40 });
    runFor(1_000);
    state.draw.mockClear();
    render({ speech: 400, activity: 400 });
    expect(runFor(1_000)).toBeGreaterThan(0);
    expect(state.draw.mock.calls.length).toBeGreaterThan(5);
  });

  it("draws when work starts after the pane rested", () => {
    render();
    runFor(5_000);
    state.draw.mockClear();
    render({ speech: 30, activity: 30 });
    runFor(1_000);
    expect(state.draw.mock.calls.length).toBeGreaterThan(5);
  });

  it("schedules no frames at all for a pane that is not the active one", () => {
    render({ active: false, speech: 30, activity: 30 });
    expect(runFor(2_000)).toBe(0);
  });

  it("never draws faster than 30 fps", () => {
    render({ speech: 30, activity: 30 });
    runFor(500);
    state.draw.mockClear();
    runFor(2_000);
    expect(state.draw.mock.calls.length / 2).toBeLessThanOrEqual(31);
  });

  // perf P1: a window hidden or minimized keeps its last frame and schedules nothing.
  it("schedules no frames while the window is minimized and resumes on restore", () => {
    render({ speech: 30, activity: 30 });
    runFor(500);
    state.windowVisible = false;
    act(() => state.listeners.forEach((fn) => fn()));
    const painted = state.draw.mock.calls.length;
    expect(runFor(3_000)).toBe(0);
    expect(state.draw.mock.calls.length).toBe(painted);
    state.windowVisible = true;
    act(() => state.listeners.forEach((fn) => fn()));
    expect(runFor(1_000)).toBeGreaterThan(0);
    expect(state.draw.mock.calls.length).toBeGreaterThan(painted);
  });
});
