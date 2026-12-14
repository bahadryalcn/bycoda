// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  saveCrewSceneEnabled,
  saveCrewTheme,
  saveWorkingMascot,
} from "../../settings/model/settings";
import { PacingUncle } from "./PacingUncle";

const state = vi.hoisted(() => ({ motion: true, windowVisible: true, paint: vi.fn() }));
vi.mock("../../settings/model/decorativeMotion", () => ({
  useDecorativeMotionEnabled: () => state.motion,
  useBackgroundMotionVisible: () => state.windowVisible,
}));
vi.mock("./pacingUncleArt", () => ({ drawPacingUncle: state.paint }));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  localStorage.removeItem("bycoda.crewTheme");
  localStorage.removeItem("bycoda.crewSceneEnabled");
  localStorage.removeItem("bycoda.workingMascot");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.motion = true;
  state.windowVisible = true;
  state.paint.mockClear();
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("ResizeObserver", undefined);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(180);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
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
const render = (visible = true) => act(() => root.render(createElement(PacingUncle, { visible })));
describe("pacing uncle animation gate", () => {
  it("paints a still character when decorative motion is disabled", () => {
    state.motion = false;
    render();
    expect(state.paint).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cancels the loop when its session becomes hidden", () => {
    render();
    expect(vi.getTimerCount()).toBe(1);
    render(false);
    expect(vi.getTimerCount()).toBe(0);
    render(true);
    expect(vi.getTimerCount()).toBe(1);
  });
  it("suspends and resumes through the central motion gate", () => {
    render();
    state.motion = false;
    render();
    expect(vi.getTimerCount()).toBe(0);
    state.motion = true;
    render();
    expect(vi.getTimerCount()).toBe(1);
  });
  it("holds the walker while the window is hidden or minimized", () => {
    render();
    expect(vi.getTimerCount()).toBe(1);
    state.windowVisible = false;
    render();
    expect(vi.getTimerCount()).toBe(0);
    const painted = state.paint.mock.calls.length;
    act(() => vi.advanceTimersByTime(1000));
    expect(state.paint).toHaveBeenCalledTimes(painted);
    state.windowVisible = true;
    render();
    expect(vi.getTimerCount()).toBe(1);
  });
  it("keeps its canvas context and observers across window and element visibility and motion pauses", () => {
    render();
    const contexts = vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls.length;
    const canvas = container.querySelector("canvas");
    for (const next of [
      () => (state.windowVisible = false),
      () => (state.windowVisible = true),
      () => (state.motion = false),
      () => (state.motion = true),
    ]) {
      next();
      render();
    }
    render(false);
    render(true);
    expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls).toHaveLength(contexts);
    expect(container.querySelector("canvas")).toBe(canvas);
    expect(vi.getTimerCount()).toBe(1);
  });
  it("keeps the walk position when the session is hidden and shown again", () => {
    render();
    act(() => vi.advanceTimersByTime(150));
    const walked = state.paint.mock.lastCall?.[3] as number;
    expect(walked).toBeGreaterThan(0);
    render(false);
    expect(state.paint).toHaveBeenLastCalledWith(expect.anything(), 180, 32, walked, "classic");
    render(true);
    expect(state.paint).toHaveBeenLastCalledWith(expect.anything(), 180, 32, walked, "classic");
  });
});

describe("pacing character follows the crew theme", () => {
  const theme = () => state.paint.mock.lastCall?.[4];
  it("shows the classic rosary uncle when no appearance was ever chosen", () => {
    expect(localStorage.getItem("bycoda.crewTheme")).toBeNull();
    render();
    expect(theme()).toBe("classic");
  });
  it.each(["banana", "", "Star-Wars", "null"])(
    "falls back to the classic uncle for an invalid stored theme %j",
    (value) => {
      localStorage.setItem("bycoda.crewTheme", value);
      render();
      expect(theme()).toBe("classic");
    },
  );
  it.each(["lotr", "star-wars", "matrix"] as const)(
    "shows the %s character when it is chosen",
    (value) => {
      localStorage.setItem("bycoda.crewTheme", value);
      render();
      expect(theme()).toBe(value);
    },
  );
  it("switches character on a theme change without a stale frame or extra timers", () => {
    render();
    expect(theme()).toBe("classic");
    act(() => saveCrewTheme("lotr"));
    expect(theme()).toBe("lotr");
    expect(vi.getTimerCount()).toBe(1);
    act(() => saveCrewTheme("star-wars"));
    expect(theme()).toBe("star-wars");
    expect(vi.getTimerCount()).toBe(1);
    act(() => saveCrewTheme("classic"));
    expect(theme()).toBe("classic");
    expect(vi.getTimerCount()).toBe(1);
  });
  it("keeps the chosen character as a still frame without timers under reduced motion", () => {
    localStorage.setItem("bycoda.crewTheme", "star-wars");
    state.motion = false;
    render();
    expect(theme()).toBe("star-wars");
    expect(vi.getTimerCount()).toBe(0);
    act(() => saveCrewTheme("lotr"));
    expect(theme()).toBe("lotr");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("is decoration only: hidden from assistive technology and never takes pointer input", () => {
    render();
    const canvas = container.querySelector("canvas")!;
    expect(canvas.getAttribute("aria-hidden")).toBe("true");
    expect(canvas.className).toContain("pointer-events-none");
  });
  it("falls back to classic when following Agent crew and Agent crew is disabled", () => {
    act(() => {
      saveCrewTheme("star-wars");
      saveCrewSceneEnabled(false);
    });
    render();
    expect(theme()).toBe("classic");
    act(() => saveCrewSceneEnabled(true));
    expect(theme()).toBe("star-wars");
    act(() => saveCrewSceneEnabled(false));
    expect(theme()).toBe("classic");
  });
  it("hides completely when working mascot is off and respects explicit mascot choices even with Agent crew off", () => {
    act(() => {
      saveCrewTheme("star-wars");
      saveCrewSceneEnabled(false);
      saveWorkingMascot("off");
    });
    render();
    expect(container.querySelector("canvas")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    act(() => saveWorkingMascot("lotr"));
    expect(container.querySelector("canvas")).not.toBeNull();
    expect(theme()).toBe("lotr");
    expect(vi.getTimerCount()).toBe(1);

    act(() => saveWorkingMascot("follow-crew"));
    expect(theme()).toBe("classic");
  });
});
