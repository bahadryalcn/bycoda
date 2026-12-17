// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import {
  recordWorkspaceKeyboardTiming,
  resetWorkspaceKeyboardTimingForTests,
  startRendererStallLog,
} from "./rendererStallLog";

class Observer {
  static supportedEntryTypes = ["long-animation-frame", "longtask"];
  static current?: Observer;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(private readonly callback: PerformanceObserverCallback) {
    Observer.current = this;
  }
  deliver(...entries: Record<string, unknown>[]) {
    this.callback(
      { getEntries: () => entries } as unknown as PerformanceObserverEntryList,
      this as unknown as PerformanceObserver,
    );
  }
}

afterEach(() => {
  resetWorkspaceKeyboardTimingForTests();
  vi.unstubAllGlobals();
});

it("records only stall timing and a fixed script category, choosing one entry per burst", () => {
  Observer.supportedEntryTypes = ["long-animation-frame", "longtask"];
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("location", new URL("http://tauri.localhost"));
  const log = vi.fn();
  const stop = startRendererStallLog(log);
  const observer = Observer.current!;
  expect(observer.observe).toHaveBeenCalledWith({ type: "long-animation-frame", buffered: false });
  observer.deliver({ duration: 100, startTime: 10 });
  expect(log).not.toHaveBeenCalled();
  observer.deliver(
    { duration: 600, startTime: 20 },
    {
      name: "private-frame",
      startTime: 100,
      duration: 900,
      blockingDuration: 830,
      styleAndLayoutStart: 950,
      scripts: [
        {
          duration: 710,
          invokerType: "event-listener",
          sourceURL: "http://tauri.localhost/assets/index-qwerty12.js?private-query",
          sourceCharPosition: 420,
        },
      ],
    },
  );
  observer.deliver({ duration: 950, startTime: 1100 });
  expect(log).toHaveBeenCalledExactlyOnceWith("warn", "ui.renderer", "main-thread stall", {
    type: "long-animation-frame",
    endedAt: expect.any(String),
    durationMs: 900,
    visible: expect.any(Boolean),
    focused: expect.any(Boolean),
    blockingMs: 830,
    styleAndLayoutMs: 50,
    scriptMs: 710,
    scriptKind: "event-listener",
    scriptBundle: "index-qwerty12.js",
    scriptOffset: 420,
  });
  stop?.();
  expect(observer.disconnect).toHaveBeenCalledOnce();
});

it("omits foreign script names and unknown script categories", () => {
  Observer.supportedEntryTypes = ["long-animation-frame"];
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("location", new URL("http://tauri.localhost"));
  const log = vi.fn();
  const stop = startRendererStallLog(log);
  Observer.current!.deliver({
    duration: 900,
    startTime: 5,
    scripts: [
      {
        duration: 700,
        invokerType: "private-function",
        sourceURL: "https://private.example/assets/index-qwerty12.js",
        sourceCharPosition: 12,
      },
    ],
  });
  expect(log.mock.lastCall?.[3]).toMatchObject({
    scriptKind: undefined,
    scriptBundle: undefined,
    scriptOffset: undefined,
  });
  stop?.();
});

it("falls back to long tasks where frame attribution is unavailable", () => {
  Observer.supportedEntryTypes = ["longtask"];
  vi.stubGlobal("PerformanceObserver", Observer);
  const log = vi.fn();
  const stop = startRendererStallLog(log);
  const observer = Observer.current!;
  expect(observer.observe).toHaveBeenCalledWith({ type: "longtask", buffered: false });
  observer.deliver({ duration: 841, startTime: 123 });
  expect(log).toHaveBeenCalledWith(
    "warn",
    "ui.renderer",
    "main-thread stall",
    expect.objectContaining({ type: "longtask", durationMs: 841 }),
  );
  stop?.();
});

it("logs slow keyboard handlers with safe action slugs and sub-step durations, throttled per burst", () => {
  const log = vi.fn();
  recordWorkspaceKeyboardTiming(
    {
      startedAt: 10,
      endedAt: 25,
      totalMs: 15,
      settingsMs: 1,
      resolveMs: 4,
      actionMs: 10,
      action: "open_search",
      matched: true,
      repeat: false,
    },
    log,
  );
  expect(log).not.toHaveBeenCalled();

  recordWorkspaceKeyboardTiming(
    {
      startedAt: 100,
      endedAt: 265,
      totalMs: 165,
      settingsMs: 8.4,
      resolveMs: 12.2,
      actionMs: 144.4,
      action: "open_search",
      matched: true,
      repeat: false,
    },
    log,
  );
  // Burst within throttle window is dropped.
  recordWorkspaceKeyboardTiming(
    {
      startedAt: 300,
      endedAt: 480,
      totalMs: 180,
      settingsMs: 1,
      resolveMs: 2,
      actionMs: 177,
      action: "close",
      matched: true,
      repeat: true,
    },
    log,
  );
  expect(log).toHaveBeenCalledExactlyOnceWith("warn", "ui.input", "slow keyboard handler", {
    action: "open_search",
    matched: true,
    repeat: false,
    totalMs: 165,
    settingsMs: 8,
    resolveMs: 12,
    actionMs: 144,
  });

  // Unsafe action strings are replaced with a fixed token so raw key text can never leak.
  recordWorkspaceKeyboardTiming(
    {
      startedAt: 6000,
      endedAt: 6150,
      totalMs: 150,
      settingsMs: 2,
      resolveMs: 3,
      actionMs: 145,
      action: "Ctrl+SecretKey!",
      matched: true,
      repeat: false,
    },
    log,
  );
  expect(log).toHaveBeenLastCalledWith(
    "warn",
    "ui.input",
    "slow keyboard handler",
    expect.objectContaining({ action: "unknown", totalMs: 150 }),
  );
});

it("correlates an overlapping keyboard action with a main-thread stall and omits stale ones", () => {
  Observer.supportedEntryTypes = ["long-animation-frame"];
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("location", new URL("http://tauri.localhost"));
  const log = vi.fn();
  const stop = startRendererStallLog(log);

  recordWorkspaceKeyboardTiming(
    {
      startedAt: 120,
      endedAt: 140,
      totalMs: 20,
      settingsMs: 2,
      resolveMs: 3,
      actionMs: 15,
      action: "open_command_palette",
      matched: true,
      repeat: false,
    },
    vi.fn(),
  );
  Observer.current!.deliver({
    startTime: 100,
    duration: 592,
    blockingDuration: 472,
    styleAndLayoutStart: 675,
    scripts: [{ duration: 550, invokerType: "event-listener" }],
  });
  expect(log).toHaveBeenCalledExactlyOnceWith(
    "warn",
    "ui.renderer",
    "main-thread stall",
    expect.objectContaining({
      durationMs: 592,
      keyboardAction: "open_command_palette",
      keyboardMatched: true,
      keyboardRepeat: false,
      keyboardTotalMs: 20,
      keyboardSettingsMs: 2,
      keyboardResolveMs: 3,
      keyboardActionMs: 15,
    }),
  );

  stop?.();

  // A stall outside the recorded keyboard timing window does not attach keyboard fields.
  const log2 = vi.fn();
  const stop2 = startRendererStallLog(log2);
  Observer.current!.deliver({
    startTime: 2000,
    duration: 600,
    scripts: [{ duration: 500, invokerType: "event-listener" }],
  });
  expect(log2.mock.lastCall?.[3]).not.toHaveProperty("keyboardAction");
  stop2?.();
});

it("keeps the slowest overlapping keyboard timing even if faster keydowns arrive before delivery", () => {
  Observer.supportedEntryTypes = ["long-animation-frame"];
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("location", new URL("http://tauri.localhost"));
  const log = vi.fn();
  const stop = startRendererStallLog(log);

  // A slow tab switch runs inside the stall frame, then two fast keydowns arrive before
  // PerformanceObserver delivers the long-animation-frame entry asynchronously.
  recordWorkspaceKeyboardTiming(
    {
      startedAt: 1000,
      endedAt: 1540,
      totalMs: 540,
      settingsMs: 1,
      resolveMs: 2,
      actionMs: 537,
      action: "next-session",
      matched: true,
      repeat: false,
    },
    vi.fn(),
  );
  recordWorkspaceKeyboardTiming(
    {
      startedAt: 1545,
      endedAt: 1546,
      totalMs: 1,
      settingsMs: 0,
      resolveMs: 1,
      actionMs: 0,
      action: "none",
      matched: false,
      repeat: false,
    },
    vi.fn(),
  );
  recordWorkspaceKeyboardTiming(
    {
      startedAt: 1620,
      endedAt: 1621,
      totalMs: 1,
      settingsMs: 0,
      resolveMs: 1,
      actionMs: 0,
      action: "none",
      matched: false,
      repeat: false,
    },
    vi.fn(),
  );

  Observer.current!.deliver({
    startTime: 990,
    duration: 590,
    blockingDuration: 520,
    styleAndLayoutStart: 1560,
    scripts: [{ duration: 550, invokerType: "event-listener" }],
  });
  expect(log).toHaveBeenCalledExactlyOnceWith(
    "warn",
    "ui.renderer",
    "main-thread stall",
    expect.objectContaining({
      keyboardAction: "next-session",
      keyboardMatched: true,
      keyboardTotalMs: 540,
      keyboardActionMs: 537,
    }),
  );
  stop?.();
});
