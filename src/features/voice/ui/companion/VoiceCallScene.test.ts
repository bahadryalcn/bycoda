// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../settings/public/decorativeMotion", () => ({
  useAudioFeedbackMotionEnabled: () => true,
  usePrefersReducedMotion: () => false,
  useMotionWindowVisible: () => true,
}));
vi.mock("../../../../shared/lib/observeResize", () => ({ observeResize: () => () => {} }));
// These tests run their own display clock; the wait between paints has its own test.
const dueTimes: number[] = [];
vi.mock("../../../../shared/lib/pacedFrame", () => ({
  requestPacedFrame: (callback: FrameRequestCallback, dueAt: number) => {
    dueTimes.push(dueAt);
    const frame = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(frame);
  },
}));

import { VoiceCallScene } from "./VoiceCallScene";

const level = { current: 0 };
const outputLevel = { current: 0 };
let host: HTMLDivElement;
let root: Root;
let frames: Map<number, FrameRequestCallback>;
let now: number;
let paints: number;
let picture: string;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  frames = new Map();
  now = 0;
  paints = 0;
  picture = "";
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
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 200, 200),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect() {
      paints++;
      picture = "";
    },
    save() {},
    restore() {},
    scale() {},
    stroke() {},
    beginPath() {},
    moveTo() {},
    fill() {},
    fillRect() {},
    getImageData: () => ({ data: [90, 140, 220, 255] }),
    roundRect(x: number, y: number, _width: number, height: number) {
      picture += `${x.toFixed(1)},${y.toFixed(1)},${height.toFixed(1)};`;
    },
  } as never);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (props: Partial<ComponentProps<typeof VoiceCallScene>>) =>
  act(() =>
    root.render(createElement(VoiceCallScene, { state: "off", level, outputLevel, ...props })),
  );
/** Runs a 120 Hz display for `seconds` and returns how often the canvas was painted. */
function play(seconds: number) {
  const before = paints;
  for (const end = now + seconds * 1000; now < end; now += 1000 / 120) {
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(now);
  }
  return paints - before;
}
const animating = () => host.querySelector("canvas")!.dataset.animating === "true";

it("draws the error of a muted call and goes back to the muted shape", () => {
  show({ state: "connected" });
  const muted = picture;
  expect(animating()).toBe(false);
  for (const state of ["error", "connected", "error", "muted"] as const) {
    show({ state });
    expect(animating()).toBe(true);
    play(4);
    expect(animating()).toBe(false);
    if (state === "error") expect(picture).not.toBe(muted);
    else expect(picture).toBe(muted);
  }
});

it("paints the settled idle wave at 30 frames a second and a call at the full rate", () => {
  show({ state: "listening" });
  expect(play(1)).toBeGreaterThan(100);
  show({ state: "off" });
  // The change to the idle shape keeps the full rate.
  expect(play(0.3)).toBeGreaterThan(30);
  play(3);
  expect(play(1)).toBeLessThanOrEqual(31);
  show({ state: "listening" });
  expect(play(1)).toBeGreaterThan(100);
});

it("asks for each frame when its paint is due, so a fast display sends no empty ones", () => {
  show({ state: "listening" });
  play(0.5);
  expect(dueTimes.at(-1)! - now).toBeLessThanOrEqual(7.5);
  expect(dueTimes.at(-1)! - now).toBeGreaterThan(-10);
  show({ state: "off" });
  play(4);
  const idle: number[] = [];
  for (let index = 0; index < 8; index++) {
    play(1 / 120);
    idle.push(dueTimes.at(-1)! - now);
  }
  expect(Math.max(...idle)).toBeGreaterThan(15);
});

it("stops while a drawer or a narrow window hides the wave", () => {
  show({ state: "listening" });
  expect(animating()).toBe(true);
  host.style.visibility = "hidden";
  show({ state: "listening", drawer: "details" });
  expect(animating()).toBe(false);
  expect(play(1)).toBe(0);
  // The window becomes wide enough to show both.
  host.style.visibility = "visible";
  act(() => void window.dispatchEvent(new Event("resize")));
  expect(animating()).toBe(true);
  host.style.visibility = "hidden";
  act(() => void window.dispatchEvent(new Event("resize")));
  expect(animating()).toBe(false);
  // A state change while it is covered does not start it again.
  show({ state: "user", drawer: "details" });
  expect(animating()).toBe(false);
  host.style.visibility = "visible";
  show({ state: "user" });
  expect(animating()).toBe(true);
});

it("draws the desktop silhouette from paths and stops when muted", () => {
  const path = vi.fn(function Path2D(_data: string) {});
  vi.stubGlobal("Path2D", path);
  show({ visual: "silhouette", state: "assistant" });
  expect(path).toHaveBeenCalled();
  expect(play(1)).toBeLessThanOrEqual(31);
  show({ visual: "silhouette", state: "muted" });
  play(1);
  expect(animating()).toBe(false);
});
