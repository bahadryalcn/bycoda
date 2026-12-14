// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrewScene } from "./CrewScene";
import { createCodeArtPainter } from "./crewCodeArt";

const state = vi.hoisted(() => ({ enabled: true, paint: vi.fn(), dispose: vi.fn() }));
vi.mock("../../settings/model/decorativeMotion", () => ({
  useDecorativeMotionEnabled: () => state.enabled,
  useBackgroundMotionVisible: () => true,
}));
vi.mock("./crewCodeArt", () => ({
  CODE_WIDTH: 1040,
  CODE_HEIGHT: 300,
  SIGN_TOP: 14,
  SIGN_HEIGHT: 58,
  CREW_TOP: 0,
  loadCrewSignLogo: () => Promise.resolve(),
  createCodeArtPainter: vi.fn(() => Object.assign(state.paint, { dispose: state.dispose })),
}));

let root: Root;
let container: HTMLDivElement;
let intersection: IntersectionObserverCallback;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
  state.enabled = true;
  state.paint.mockClear();
  vi.mocked(createCodeArtPainter).mockClear();
  state.dispose.mockClear();
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    imageSmoothingEnabled: true,
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersection = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (workingCount: number, paused = false) =>
  act(() => root.render(createElement(CrewScene, { variant: "background", workingCount, paused })));
const enter = () =>
  act(() =>
    intersection(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    ),
  );
const settle = (ms = 5_000) => act(() => vi.advanceTimersByTime(ms));

describe("crew scene background loop", () => {
  it("starts the existing wall clock when an initially paused scene becomes visible", () => {
    show(3, true);
    enter();
    settle(6_000);
    show(3, false);
    expect(state.paint.mock.calls.at(-1)?.[3]).toBe(6_000);
  });
  it("retains painter and last frame across pause toggles on the existing wall clock", () => {
    show(3);
    enter();
    settle(1_000);
    const creations = vi.mocked(createCodeArtPainter).mock.calls.length;
    const paints = state.paint.mock.calls.length;
    const disposals = state.dispose.mock.calls.length;
    show(3, true);
    expect(createCodeArtPainter).toHaveBeenCalledTimes(creations);
    expect(state.dispose).toHaveBeenCalledTimes(disposals);
    expect(state.paint).toHaveBeenCalledTimes(paints);
    expect(vi.getTimerCount()).toBe(0);
    settle(5_000);
    show(3, false);
    expect(createCodeArtPainter).toHaveBeenCalledTimes(creations);
    expect(state.dispose).toHaveBeenCalledTimes(disposals);
    expect(state.paint.mock.calls.at(-1)?.[3]).toBe(6_000);
    expect(vi.getTimerCount()).toBe(1);
    show(3, true);
    expect(createCodeArtPainter).toHaveBeenCalledTimes(creations);
    expect(vi.getTimerCount()).toBe(0);
  });
  // perf P6: no repaint timer for a crew that is not working.
  it("keeps no repeating timer while no agent is working", () => {
    show(0);
    enter();
    settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  // perf P6: a crew that stays idle must stop repainting.
  it("stops repainting after an idle crew has settled", () => {
    show(0);
    enter();
    settle();
    const painted = state.paint.mock.calls.length;
    settle(10_000);
    expect(state.paint.mock.calls.length - painted).toBe(0);
  });

  it("animates while agents are working", () => {
    show(3);
    enter();
    settle(1_000);
    const painted = state.paint.mock.calls.length;
    settle(2_000);
    expect(state.paint.mock.calls.length).toBeGreaterThan(painted);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });

  it("holds the last pose without a timer while a reply streams, then resumes", () => {
    show(3, true);
    enter();
    settle(1_000);
    expect(state.paint).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    const painted = state.paint.mock.calls.length;
    settle(5_000);
    expect(state.paint.mock.calls.length).toBe(painted);
    show(3, false);
    settle(1_000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(state.paint.mock.calls.length).toBeGreaterThan(painted);
  });

  it("runs no timers while scrolled out of view", () => {
    show(3);
    enter();
    act(() =>
      intersection(
        [{ isIntersecting: false } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    settle(1_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs no timers when decorative motion is off", () => {
    state.enabled = false;
    show(3);
    enter();
    settle(1_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases its loop and painter on unmount", () => {
    show(3);
    enter();
    settle(1_000);
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    expect(state.dispose).toHaveBeenCalled();
    root = createRoot(container);
  });
});
