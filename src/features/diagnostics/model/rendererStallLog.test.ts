// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { startRendererStallLog } from "./rendererStallLog";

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

afterEach(() => vi.unstubAllGlobals());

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
