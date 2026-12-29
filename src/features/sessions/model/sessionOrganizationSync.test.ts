// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  refreshSessionLayout,
  startLegacyTransfer,
  useSessionOrganizationSync,
} from "./sessionOrganizationSync";

const state = vi.hoisted(() => ({
  sync: vi.fn(),
  legacyPaths: ["open", "other"] as string[],
  groupLayout: vi.fn(),
}));
vi.mock("./sessionOrganizationHost", () => ({
  legacyPaths: () => state.legacyPaths,
  syncLayout: state.sync,
}));
vi.mock("./sessionOrganizationCache", () => ({
  nativeLayout: () => true,
  groupLayout: state.groupLayout,
  groupPaths: (cwd: string) => (cwd === "active" ? ["active"] : ["open", "other"]),
}));
vi.mock("../../group-lock/public/projectLock", () => ({ isProjectLocked: () => false }));
vi.mock("../../projects/public/recents", () => ({
  loadRecents: () => [],
  sameProjectPath: (a: string, b: string) => a === b,
}));
vi.mock("../../projects/public/projectRepositories", () => ({
  savedProjectLinks: () => ({ copiesOf: (key: string) => [key] }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  state.sync.mockReset();
  state.groupLayout.mockReset();
  state.legacyPaths = ["open", "other"];
});

it("does not make agent folder reads wait for or fail with an unrelated peer", async () => {
  state.sync.mockImplementation(async (path) => {
    if (path === "other") throw new Error("offline");
    return true;
  });
  await expect(refreshSessionLayout("open")).resolves.toBeUndefined();
  await expect(refreshSessionLayout("other")).rejects.toThrow("offline");
});

it("backs off only failed legacy paths and suspends all transfer work while hidden", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { hidden: true });
  vi.stubGlobal("document", page);
  state.sync.mockImplementation(async (path) => path === "open");
  const stop = startLegacyTransfer();
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.sync).not.toHaveBeenCalled();
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(3));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.sync.mock.calls.map(([path]) => path)).toEqual(["open", "other", "other"]);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(state.sync).toHaveBeenCalledTimes(3);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(4));
    expect(state.sync.mock.calls[3][0]).toBe("other");
  } finally {
    stop();
  }
});

it("stops retrying deterministically blocked legacy paths while continuing transient retries", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  state.sync.mockImplementation(async (path) => (path === "open" ? "blocked" : false));
  const stop = startLegacyTransfer();
  try {
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(3));
    await vi.advanceTimersByTimeAsync(120_000);
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(4));
    expect(state.sync.mock.calls.map(([path]) => path)).toEqual([
      "open",
      "other",
      "other",
      "other",
    ]);
  } finally {
    stop();
  }
});

it("pauses active polling while hidden (including hide during read), refreshes once on return, avoids overlapping focus calls and stops after unmount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  state.legacyPaths = [];
  let hidden = true;
  const originalHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });

  let releaseRead: (() => void) | undefined;
  state.sync.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        releaseRead = () => resolve(true);
      }),
  );

  function Harness() {
    useSessionOrganizationSync("active", "");
    return null;
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    // 1. Mounted while hidden: no read and no active timer.
    await act(async () => root.render(createElement(Harness)));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.sync).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    // 2. Visibility return triggers exactly one refresh; overlapping focus does not start a second.
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(state.sync).toHaveBeenCalledTimes(1);

    // 3. Hide while read is in flight: settling must not arm a timer.
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    releaseRead?.();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.sync).toHaveBeenCalledTimes(1);

    // 4. Return to visible triggers one refresh, completes and arms the visible poll timer.
    state.sync.mockResolvedValue(true);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(1);

    // 5. Hiding while idle clears the pending timer.
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.sync).toHaveBeenCalledTimes(2);

    // 6. Unmount stops all future focus, visibility and timer work.
    await act(async () => root.unmount());
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.sync).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
    if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
    else delete (document as { hidden?: boolean }).hidden;
  }
});

it("runs one immediate return refresh when the window hides and shows again during an in-flight read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  state.legacyPaths = [];
  let hidden = false;
  const originalHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });

  let releaseFirst: (() => void) | undefined;
  state.sync.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        releaseFirst = () => resolve(true);
      }),
  );
  state.sync.mockResolvedValue(true);

  function Harness() {
    useSessionOrganizationSync("active", "");
    return null;
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(1));

    // Hide and show again while the first read is still running.
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    // Another visibility/focus return while still running coalesces into the single pending refresh.
    document.dispatchEvent(new Event("visibilitychange"));
    expect(state.sync).toHaveBeenCalledTimes(1);

    // Once the first read settles, the queued return refresh runs immediately without waiting 4s.
    releaseFirst?.();
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(2));
    // No third immediate read fires; only the 4s poll timer is armed.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.sync).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    await act(async () => root.unmount());
    if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
    else delete (document as { hidden?: boolean }).hidden;
  }
});
