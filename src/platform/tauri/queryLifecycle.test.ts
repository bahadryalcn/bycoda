// @vitest-environment happy-dom
import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { BRIEF_BLUR_MS, installQueryLifecycle } from "./queryLifecycle";
import {
  FOREGROUND_BATCH,
  startForegroundPolling,
  subscribeAppForeground,
} from "../../shared/lib/foregroundPolling";

const native = vi.hoisted(() => ({
  isVisible: vi.fn(async () => true),
  isMinimized: vi.fn(async () => false),
  isFocused: vi.fn(async () => true),
  onFocusChanged: vi.fn(),
  onResized: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => native }));
let stop: (() => void) | undefined;
// The native read that follows a focus event must agree with it.
const nativeFocus = (focus: (event: { payload: boolean }) => void, payload: boolean) => {
  native.isFocused.mockResolvedValue(payload);
  focus({ payload });
};
// Native reads are shared and coalesced, so drain the whole microtask queue.
const settle = async () => {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
};
afterEach(() => {
  stop?.();
  stop = undefined;
  onlineManager.setOnline(true);
  native.isFocused.mockResolvedValue(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("uses native focus when DOM visibility is stale and handles offline/online events", async () => {
  const releaseFocus = vi.fn(),
    releaseResize = vi.fn();
  let focus!: (event: { payload: boolean }) => void;
  let resize!: () => void;
  native.onFocusChanged.mockImplementation(async (listener) => {
    focus = listener;
    return releaseFocus;
  });
  native.onResized.mockImplementation(async (listener) => {
    resize = listener;
    return releaseResize;
  });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  stop = installQueryLifecycle();
  await settle();
  expect(focusManager.isFocused()).toBe(true);
  // Native hide/minimize can leave WebView visibilityState at visible.
  vi.useFakeTimers();
  nativeFocus(focus, false);
  await vi.advanceTimersByTimeAsync(BRIEF_BLUR_MS);
  expect(focusManager.isFocused()).toBe(false);
  vi.useRealTimers();
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(focusManager.isFocused()).toBe(false);
  // A focused native window wins over a stale hidden DOM snapshot as well.
  nativeFocus(focus, true);
  window.dispatchEvent(new Event("focus"));
  expect(focusManager.isFocused()).toBe(true);
  visibility.mockReturnValue("visible");
  native.isMinimized.mockResolvedValueOnce(true);
  resize();
  await settle();
  expect(focusManager.isFocused()).toBe(false);
  window.dispatchEvent(new Event("offline"));
  expect(onlineManager.isOnline()).toBe(false);
  window.dispatchEvent(new Event("online"));
  expect(onlineManager.isOnline()).toBe(true);
  stop();
  stop = undefined;
  expect(releaseFocus).toHaveBeenCalledOnce();
  expect(releaseResize).toHaveBeenCalledOnce();
});

it("ignores a brief blur and refetches one frame after a long one", async () => {
  let focus!: (event: { payload: boolean }) => void;
  native.onFocusChanged.mockImplementation(async (listener) => {
    focus = listener;
    return () => undefined;
  });
  native.onResized.mockResolvedValue(() => undefined);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.useFakeTimers();
  stop = installQueryLifecycle();
  await settle();
  const refresh = vi.fn();
  const polling = startForegroundPolling(refresh, 60_000);
  const changes = vi.fn();
  const unsubscribe = focusManager.subscribe(changes);
  try {
    nativeFocus(focus, false);
    await vi.advanceTimersByTimeAsync(BRIEF_BLUR_MS - 1);
    nativeFocus(focus, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(changes).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();

    nativeFocus(focus, false);
    await vi.advanceTimersByTimeAsync(BRIEF_BLUR_MS);
    expect(focusManager.isFocused()).toBe(false);
    nativeFocus(focus, true);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(focusManager.isFocused()).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(focusManager.isFocused()).toBe(true);
  } finally {
    unsubscribe();
    polling.stop();
    vi.useRealTimers();
  }
});

it("staggered foreground subscribers skip brief blur and unsubscribe safely", async () => {
  let focus!: (event: { payload: boolean }) => void;
  native.onFocusChanged.mockImplementation(async (listener) => {
    focus = listener;
    return () => undefined;
  });
  native.onResized.mockResolvedValue(() => undefined);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.useFakeTimers();
  stop = installQueryLifecycle();
  await settle();
  const callbacks = Array.from({ length: FOREGROUND_BATCH + 1 }, () => vi.fn());
  const releases = callbacks.map(subscribeAppForeground);
  try {
    nativeFocus(focus, false);
    await vi.advanceTimersByTimeAsync(BRIEF_BLUR_MS - 1);
    nativeFocus(focus, true);
    await vi.advanceTimersByTimeAsync(50);
    expect(callbacks.every((callback) => callback.mock.calls.length === 0)).toBe(true);
    nativeFocus(focus, false);
    await vi.advanceTimersByTimeAsync(BRIEF_BLUR_MS);
    nativeFocus(focus, true);
    expect(callbacks.every((callback) => callback.mock.calls.length === 0)).toBe(true);
    await vi.advanceTimersToNextFrame();
    const first = callbacks.slice(0, FOREGROUND_BATCH);
    expect(first.every((callback) => callback.mock.calls.length === 1)).toBe(true);
    expect(callbacks[FOREGROUND_BATCH]).not.toHaveBeenCalled();
    releases[FOREGROUND_BATCH]();
    await vi.advanceTimersToNextFrame();
    expect(callbacks[FOREGROUND_BATCH]).not.toHaveBeenCalled();
  } finally {
    releases.forEach((release) => release());
    vi.useRealTimers();
  }
});

it("returns focus while WebKit still reports the document hidden", async () => {
  let focus!: (event: { payload: boolean }) => void;
  native.onFocusChanged.mockImplementation(async (listener) => {
    focus = listener;
    return () => undefined;
  });
  native.onResized.mockResolvedValue(() => undefined);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  stop = installQueryLifecycle();
  await settle();
  const callback = vi.fn();
  const release = subscribeAppForeground(callback);
  try {
    nativeFocus(focus, false);
    await vi.advanceTimersByTimeAsync(BRIEF_BLUR_MS);
    // No frame is ever painted while the DOM snapshot stays hidden.
    vi.stubGlobal("requestAnimationFrame", () => 1);
    hidden.mockReturnValue(true);
    nativeFocus(focus, true);
    await vi.advanceTimersByTimeAsync(10);
    expect(focusManager.isFocused()).toBe(true);
    expect(callback).toHaveBeenCalledOnce();
  } finally {
    release();
    vi.useRealTimers();
  }
});

it("restores focus on show when a resize burst supersedes the show read", async () => {
  let resize!: () => void;
  native.onFocusChanged.mockResolvedValue(() => undefined);
  native.onResized.mockImplementation(async (listener) => {
    resize = listener;
    return () => undefined;
  });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  stop = installQueryLifecycle();
  await settle();
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(focusManager.isFocused()).toBe(false);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  // A newer read starts before the show read settles and sees the unchanged state.
  resize();
  await settle();
  expect(focusManager.isFocused()).toBe(true);
});

it("pauses idle work on native minimize even when DOM visibility stays visible", async () => {
  vi.useFakeTimers();
  let resize!: () => void;
  let focus!: (event: { payload: boolean }) => void;
  native.onFocusChanged.mockImplementation(async (listener) => {
    focus = listener;
    return () => undefined;
  });
  native.onResized.mockImplementation(async (listener) => {
    resize = listener;
    return () => undefined;
  });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  stop = installQueryLifecycle();
  await settle();
  const refresh = vi.fn();
  const polling = startForegroundPolling(refresh, 1_000);
  try {
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    focus({ payload: false });
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledOnce();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(refresh).toHaveBeenCalledTimes(2);

    native.isMinimized.mockResolvedValueOnce(true);
    resize();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    focus({ payload: true });
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(refresh).toHaveBeenCalledTimes(3);
  } finally {
    polling.stop();
    vi.useRealTimers();
  }
});

it("falls back to DOM focus on show when every native read fails", async () => {
  native.onFocusChanged.mockResolvedValue(() => undefined);
  native.onResized.mockResolvedValue(() => undefined);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  stop = installQueryLifecycle();
  await settle();
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(focusManager.isFocused()).toBe(false);
  for (const query of [native.isVisible, native.isMinimized, native.isFocused])
    query.mockRejectedValueOnce(new Error("unsupported"));
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(focusManager.isFocused()).toBe(true);
});

it("releases subscriptions that finish registering after the provider is removed", async () => {
  let complete!: (release: () => void) => void;
  const release = vi.fn();
  native.onFocusChanged.mockReturnValue(
    new Promise<() => void>((resolve) => {
      complete = resolve;
    }),
  );
  native.onResized.mockResolvedValue(() => undefined);
  stop = installQueryLifecycle();
  stop();
  stop = undefined;
  complete(release);
  await Promise.resolve();
  expect(release).toHaveBeenCalledOnce();
});
