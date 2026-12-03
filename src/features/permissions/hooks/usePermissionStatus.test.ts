// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  read: vi.fn(),
}));
vi.mock("../../../platform/tauri/systemPermissions", () => ({
  systemPermissionsStatus: native.read,
}));
vi.mock("../../../shared/i18n", () => ({ t: (s: string) => s }));
let usePermissionStatus: typeof import("./usePermissionStatus").usePermissionStatus;
beforeEach(async () => {
  vi.resetModules();
  ({ usePermissionStatus } = await import("./usePermissionStatus"));
});
const report = (state: string) => ({
  version: 1,
  platform: "macos",
  signing: "stable",
  elevated: null,
  entries: [{ id: "microphone", state, canRequest: false, canOpenSettings: true }],
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("rechecks on focus, clears failed grants and skips reads while unsubscribed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.read.mockResolvedValue(report("granted"));
  const root = createRoot(document.createElement("div"));
  let current!: ReturnType<typeof usePermissionStatus>;
  function Probe() {
    current = usePermissionStatus(["microphone"]);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  expect(current.entries[0].state).toBe("granted");
  native.read.mockRejectedValue(new Error("command unavailable"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(current.entries[0].state).toBe("unknown");
  expect(current.failed).toBe(true);
  native.read.mockResolvedValue(report("denied"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(current.entries[0].state).toBe("denied");
  act(() => root.unmount());
  native.read.mockClear();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(native.read).not.toHaveBeenCalled();
});

it("shares one report and one focus read across consumers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const listen = vi.spyOn(window, "addEventListener");
  native.read.mockResolvedValue(report("granted"));
  const root = createRoot(document.createElement("div"));
  const seen: ReturnType<typeof usePermissionStatus>[] = [];
  function Probe({ index }: { index: number }) {
    seen[index] = usePermissionStatus(["microphone"]);
    return null;
  }
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        [0, 1, 2, 3, 4, 5, 6].map((i) => createElement(Probe, { key: i, index: i })),
      ),
    ),
  );
  expect(native.read).toHaveBeenCalledTimes(1);
  expect(listen.mock.calls.filter(([type]) => (type as string) === "focus")).toHaveLength(1);
  expect(seen.every((row) => row.entries[0].state === "granted")).toBe(true);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(native.read).toHaveBeenCalledTimes(2);
  // A failed read flips every consumer together and never keeps a stale grant.
  native.read.mockRejectedValue(new Error("command unavailable"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(seen.every((row) => row.failed && row.entries[0].state === "unknown")).toBe(true);
  act(() => root.unmount());
  listen.mockRestore();
});

it("renders the cached notification grant on re-entry without another native read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const known = report("granted");
  known.entries[0].id = "notifications";
  native.read.mockResolvedValue(known);
  const root = createRoot(document.createElement("div"));
  const states: string[] = [];
  function Probe() {
    states.push(usePermissionStatus(["notifications"]).entries[0].state);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  expect(states.at(-1)).toBe("granted");
  act(() => root.render(null));
  states.length = 0;
  native.read.mockClear();
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(states).toEqual(["granted"]);
    expect(native.read).not.toHaveBeenCalled();
    act(() => root.render(null));
    window.dispatchEvent(new Event("focus"));
    expect(native.read).not.toHaveBeenCalled();
    native.read.mockResolvedValue({
      ...known,
      entries: [{ ...known.entries[0], state: "denied" }],
    });
    states.length = 0;
    await act(async () => root.render(createElement(Probe)));
    expect(states[0]).toBe("granted");
    expect(states).not.toContain("unknown");
    expect(states.at(-1)).toBe("denied");
    expect(native.read).toHaveBeenCalledTimes(1);

    let finishOldRead!: (value: unknown) => void;
    native.read.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOldRead = resolve;
      }),
    );
    await act(async () => window.dispatchEvent(new Event("focus")));
    act(() => root.render(null));
    window.dispatchEvent(new Event("focus"));
    native.read.mockResolvedValue(known);
    await act(async () => root.render(createElement(Probe)));
    await act(async () => finishOldRead({ ...known, entries: [] }));
    expect(states.at(-1)).toBe("granted");
  } finally {
    act(() => root.unmount());
  }
});

it("joins a current focus read but an explicit recheck always reads again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.read.mockResolvedValue(report("denied"));
  const root = createRoot(document.createElement("div"));
  let current!: ReturnType<typeof usePermissionStatus>;
  function Probe() {
    current = usePermissionStatus(["microphone"]);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  const pending: ((value: unknown) => void)[] = [];
  native.read.mockImplementation(() => new Promise((done) => pending.push(done)));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(native.read).toHaveBeenCalledTimes(2);
  await act(async () => {
    void current.refresh();
  });
  expect(native.read).toHaveBeenCalledTimes(3);
  // The older probe started before the recheck must not overwrite its result.
  await act(async () => pending[1](report("granted")));
  await act(async () => pending[0](report("denied")));
  expect(current.entries[0].state).toBe("granted");
  act(() => root.unmount());
});

it("pauses the setup poll while the window is hidden and reads once when it shows again (#603)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  native.read.mockResolvedValue(report("denied"));
  const root = createRoot(document.createElement("div"));
  function Probe() {
    usePermissionStatus(["microphone"], true);
    return null;
  }
  let hidden = false;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  try {
    await act(async () => root.render(createElement(Probe)));
    native.read.mockClear();
    hidden = true;
    await act(async () => vi.advanceTimersByTime(5000));
    expect(native.read).not.toHaveBeenCalled();
    hidden = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(native.read).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  } finally {
    visibility.mockRestore();
  }
});
it("polls only during setup and stops when the dialog closes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  native.read.mockResolvedValue(report("denied"));
  const root = createRoot(document.createElement("div"));
  let current!: ReturnType<typeof usePermissionStatus>;
  function Probe({ open }: { open: boolean }) {
    current = usePermissionStatus(["microphone"], open);
    return null;
  }
  await act(async () => root.render(createElement(Probe, { open: false })));
  await act(async () => vi.advanceTimersByTime(2000));
  expect(native.read).toHaveBeenCalledTimes(1);
  await act(async () => root.render(createElement(Probe, { open: true })));
  native.read.mockResolvedValue(report("granted"));
  await act(async () => vi.advanceTimersByTime(1000));
  expect(current.entries[0].state).toBe("granted");
  await act(async () => root.render(createElement(Probe, { open: false })));
  expect(vi.getTimerCount()).toBe(0);
  act(() => root.unmount());
});
