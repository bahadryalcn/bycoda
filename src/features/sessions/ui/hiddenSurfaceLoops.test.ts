// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StateIllustration } from "../../../shared/ui/StateIllustration";
import { useMediaState } from "./useMediaState";
import { usePacedText } from "./wordFade";

const shown = new Set<(visible: boolean) => void>();
vi.mock("../../../shared/lib/observeVisible", () => ({
  observeVisible: (_element: Element, listener: (visible: boolean) => void) => {
    shown.add(listener);
    return () => shown.delete(listener);
  },
  windowVisible: () => !document.hidden,
  subscribeWindowVisible: (listener: () => void) => {
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
}));
const setShown = (visible: boolean) => act(() => shown.forEach((listener) => listener(visible)));

let root: Root;
let frames: Map<number, FrameRequestCallback>;
let hidden = false;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  frames = new Map();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => frames.delete(handle));
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  shown.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("holds the illustration's timer and step while out of view", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const container = document.createElement("div");
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(createElement(StateIllustration, { name: "error" })));
  const step = () => container.querySelector("img")!.dataset.step;
  act(() => vi.advanceTimersByTime(1000));
  const held = step();
  expect(held).not.toBe("0");
  setShown(false);
  expect(vi.getTimerCount()).toBe(0);
  expect(step()).toBe(held);
  setShown(true);
  act(() => vi.advanceTimersByTime(200));
  expect(step()).not.toBe(held);
});

it("requests no playback frame while the progress bar is out of view", () => {
  const media = Object.assign(document.createElement("div"), {
    paused: false,
    ended: false,
    duration: 10,
    currentTime: 2,
    muted: false,
    volume: 1,
  }) as unknown as HTMLMediaElement;
  const bar = createRef<HTMLDivElement>() as { current: HTMLDivElement };
  bar.current = document.createElement("div");
  function Probe() {
    useMediaState(media, bar);
    return null;
  }
  act(() => root.render(createElement(Probe)));
  act(() => void media.dispatchEvent(new Event("play")));
  expect(frames.size).toBe(1);
  setShown(false);
  expect(frames.size).toBe(0);
  act(() => void media.dispatchEvent(new Event("play")));
  expect(frames.size).toBe(0);
  Object.assign(media, { currentTime: 5 });
  setShown(true);
  expect(frames.size).toBe(1);
  expect(bar.current.style.getPropertyValue("--p")).toBe("0.5");
});

it("runs no word reveal while the window is hidden, and paces new text after it returns", () => {
  const result = { text: "" };
  function Probe({ text }: { text: string }) {
    result.text = usePacedText(text, true).text;
    return null;
  }
  const render = (text: string) => act(() => root.render(createElement(Probe, { text })));
  const turn = () => act(() => void document.dispatchEvent(new Event("visibilitychange")));
  hidden = true;
  render("one two three ");
  act(() => vi.advanceTimersByTime(500));
  expect(frames.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(result.text).toBe("one two three ");
  hidden = false;
  turn();
  render("one two three four five six ");
  act(() => vi.advanceTimersByTime(50));
  expect(frames.size).toBe(1);
});
