// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VoiceCore } from "./VoiceCore";
import { VoiceCompanionStatus } from "./VoiceCompanionStatus";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const spokeLength = (line: Element) =>
  Math.hypot(
    Number(line.getAttribute("x2")) - Number(line.getAttribute("x1")),
    Number(line.getAttribute("y2")) - Number(line.getAttribute("y1")),
  );

it("follows the measured input while you speak and stays flat when muted", () => {
  const level = { current: 0.9 };
  act(() =>
    root.render(
      createElement(VoiceCore, { state: "listening", level, name: "", avatar: undefined }),
    ),
  );
  const core = host.querySelector<HTMLElement>("[data-state]")!;
  expect(core.dataset.pose).toBe("user");
  const loud = Math.max(...[...host.querySelectorAll("[data-spoke]")].map(spokeLength));
  expect(loud).toBeGreaterThan(4);

  act(() =>
    root.render(
      createElement(VoiceCore, { state: "connected", level, name: "", avatar: undefined }),
    ),
  );
  expect(core.dataset.pose).toBe("connected");
  const quiet = Math.max(...[...host.querySelectorAll("[data-spoke]")].map(spokeLength));
  expect(quiet).toBeCloseTo(1, 1);
});

it("keeps requesting frames across blur and resumes after hiding without focus", () => {
  let frame: FrameRequestCallback = () => {};
  const request = vi.fn((callback: FrameRequestCallback) => {
    frame = callback;
    return 7;
  });
  const cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    act(() =>
      root.render(
        createElement(VoiceCore, {
          state: "assistant",
          level: { current: 0 },
          name: "",
          avatar: undefined,
        }),
      ),
    );
    expect(request).toHaveBeenCalledTimes(1);
    hasFocus.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(cancel).not.toHaveBeenCalled();
    frame(performance.now());
    // The wait for the next paint sleeps on a timer instead of taking every display frame.
    vi.advanceTimersByTime(20);
    expect(request).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(13);
    expect(request).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cancel).toHaveBeenCalledWith(7);
    expect(request).toHaveBeenCalledTimes(2);
    expect(host.querySelector<HTMLElement>("[data-state]")?.dataset.pose).toBe("assistant");
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    hidden.mockRestore();
    hasFocus.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("draws a broken ring without turning arcs on error and shows the avatar initial", () => {
  act(() =>
    root.render(
      createElement(VoiceCore, {
        state: "error",
        level: { current: 0 },
        name: "Emir",
        avatar: undefined,
      }),
    ),
  );
  expect(host.querySelector("[data-turn]")).toBeNull();
  expect(host.querySelector("[data-initial]")?.getAttribute("data-initial")).toBe("E");
});

it("shows the latest spoken line below the call status", () => {
  const props = {
    artwork: "listening" as const,
    working: false,
    audioLevel: { current: 0.5 },
    statusText: "Listening",
    sessionStatusText: "",
    caption: "Latest spoken line",
    onStopWork: () => {},
  };
  act(() => root.render(createElement(VoiceCompanionStatus, props)));
  expect(host.querySelector('[data-layout="stage"] [data-size="stage"]')).not.toBeNull();
  expect(host.textContent).toContain("Latest spoken line");
});

it("shrinks the stage wave to the small size while it yields room to an error", () => {
  const props = {
    artwork: "muted" as const,
    working: false,
    audioLevel: { current: 0 },
    statusText: "Ready to connect",
    sessionStatusText: "",
    name: "Emir",
    avatar: undefined,
    caption: "",
    onStopWork: () => {},
  };
  act(() => root.render(createElement(VoiceCompanionStatus, { ...props, yielding: true })));
  expect(host.querySelector('[data-call-art="wave"]')?.getAttribute("data-size")).toBe("small");
  act(() => root.render(createElement(VoiceCompanionStatus, props)));
  expect(host.querySelector('[data-call-art="wave"]')?.getAttribute("data-size")).toBe("stage");
});
