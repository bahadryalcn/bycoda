// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  value: null as unknown,
  updateValue: null as unknown,
  identity: undefined as { machineId: string; environmentId: string } | undefined,
  hidden: { current: false },
  polls: vi.fn(),
  renders: vi.fn(),
  recovered: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    if (command === "local_host_bundle_update") return fake.updateValue;
    if (command !== "local_host_bundle_status") return null;
    fake.polls();
    return fake.value;
  },
}));
vi.mock("./localHostState", () => ({
  localHostIdentity: () => fake.identity,
}));
vi.mock("./remoteHealth", () => ({
  notifyRemoteRecovered: (environmentId?: string) => fake.recovered(environmentId),
}));

import {
  bundledHostWaitsForSessions,
  updateBundledHostNow,
  useBundledHostStatus,
} from "./bundledHostStatus";

function Consumer() {
  fake.renders();
  const status = useBundledHostStatus();
  return createElement("span", null, status?.state ?? "none");
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  fake.value = null;
  fake.updateValue = null;
  fake.identity = undefined;
  fake.recovered.mockClear();
  fake.hidden.current = false;
  vi.useRealTimers();
  // Restores the browser's own `document.hidden` getter.
  delete (document as { hidden?: boolean }).hidden;
});

function setHidden(hidden: boolean) {
  fake.hidden.current = hidden;
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => fake.hidden.current,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function mount(count: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  const consumers = Array.from({ length: count }, () => createElement(Consumer));
  await act(async () => root.render(createElement("div", null, ...consumers)));
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  };
  return container;
}

it("shares one native poll across consumers and pauses while the document is hidden", async () => {
  vi.useFakeTimers();
  fake.value = { state: "current" };
  fake.polls.mockClear();
  await mount(3);
  expect(fake.polls).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(fake.polls).toHaveBeenCalledTimes(2);

  await act(async () => setHidden(true));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(fake.polls).toHaveBeenCalledTimes(2);

  await act(async () => setHidden(false));
  expect(fake.polls).toHaveBeenCalledTimes(3);
});

it("refreshes on visible focus and coalesces focus with show", async () => {
  vi.useFakeTimers();
  fake.value = { state: "current" };
  fake.polls.mockClear();
  await mount(1);
  expect(fake.polls).toHaveBeenCalledTimes(1);

  await act(async () => setHidden(true));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(fake.polls).toHaveBeenCalledTimes(1);

  await act(async () => setHidden(false));
  expect(fake.polls).toHaveBeenCalledTimes(2);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(fake.polls).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(300);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(fake.polls).toHaveBeenCalledTimes(3);
});

it("does not rerender consumers after an equal status reply", async () => {
  vi.useFakeTimers();
  fake.value = { state: "current", installed: "1.0.0" };
  await mount(2);
  fake.renders.mockClear();
  fake.value = { state: "current", installed: "1.0.0" };
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(fake.renders).not.toHaveBeenCalled();
});

it("stops the poller when the last consumer unmounts", async () => {
  vi.useFakeTimers();
  fake.value = { state: "current" };
  fake.polls.mockClear();
  await mount(2);
  cleanup?.();
  cleanup = undefined;
  fake.polls.mockClear();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(fake.polls).not.toHaveBeenCalled();
});

it("waits for sessions by the native reason, not by the display message", () => {
  expect(
    bundledHostWaitsForSessions({
      state: "deferred",
      message: "Reworded or localized text.",
      reason: "waiting-for-sessions",
    }),
  ).toBe(true);
  expect(
    bundledHostWaitsForSessions({
      state: "deferred",
      message: "The host update waits until running sessions finish.",
    }),
  ).toBe(false);
  expect(
    bundledHostWaitsForSessions({
      state: "current",
      reason: "waiting-for-sessions",
    }),
  ).toBe(false);
  expect(bundledHostWaitsForSessions(null)).toBe(false);
});

it("notifies recovery after a successful bundled Host update and skips failed or deferred updates", async () => {
  fake.identity = { machineId: "local-1", environmentId: "env-local" };

  fake.updateValue = { state: "updated" };
  await expect(updateBundledHostNow()).resolves.toEqual({ state: "updated" });
  expect(fake.recovered).toHaveBeenCalledTimes(1);
  expect(fake.recovered).toHaveBeenCalledWith("env-local");

  fake.recovered.mockClear();
  fake.updateValue = null;
  await expect(updateBundledHostNow()).resolves.toBeNull();
  expect(fake.recovered).toHaveBeenCalledTimes(1);
  expect(fake.recovered).toHaveBeenCalledWith("env-local");

  fake.recovered.mockClear();
  fake.updateValue = { state: "failed", message: "installer error" };
  await expect(updateBundledHostNow()).resolves.toEqual({
    state: "failed",
    message: "installer error",
  });
  expect(fake.recovered).not.toHaveBeenCalled();

  fake.updateValue = { state: "deferred", reason: "waiting-for-sessions" };
  await expect(updateBundledHostNow()).resolves.toEqual({
    state: "deferred",
    reason: "waiting-for-sessions",
  });
  expect(fake.recovered).not.toHaveBeenCalled();
});
