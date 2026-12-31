// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActivitySources } from "../ui/ActivitySources";
import { useActivityOverview, type ActivityOverview } from "./useActivityOverview";

const mocks = vi.hoisted(() => ({
  getActivitySummary: vi.fn(),
  listDevices: vi.fn(),
  reportAccountFailure: vi.fn(),
  loadCombinedActivity: vi.fn(),
  machineRefs: vi.fn(() => [] as { id: string; name: string; local: boolean }[]),
}));
vi.mock("../../account", () => ({
  accountApi: () => ({
    getActivitySummary: mocks.getActivitySummary,
    listDevices: mocks.listDevices,
  }),
  reportAccountFailure: mocks.reportAccountFailure,
  useAccountState: () => ({ phase: "signed-in" }),
}));
vi.mock("../../connections/public/connections", () => ({
  useRemoteMachines: () => ({ machines: [] }),
}));
vi.mock("../model/machineActivity", () => ({
  loadCombinedActivity: mocks.loadCombinedActivity,
  machineRefs: mocks.machineRefs,
}));

const summary = {
  perDevice: [{ deviceId: "d1", today: 1, week: 2, month: 3, year: 4 }],
};

let hidden = false;

beforeEach(() => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  mocks.getActivitySummary.mockResolvedValue(summary);
  mocks.listDevices.mockResolvedValue({ items: [{ id: "d1", name: "PC" }] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // Removes the own property so `document.hidden` falls back to the prototype getter.
  delete (document as { hidden?: boolean }).hidden;
  hidden = false;
  mocks.getActivitySummary.mockReset();
  mocks.listDevices.mockReset();
  mocks.reportAccountFailure.mockReset();
  mocks.loadCombinedActivity.mockReset();
  mocks.machineRefs.mockReset().mockReturnValue([]);
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  function Owner() {
    useActivityOverview();
    return null;
  }
  await act(async () => root.render(createElement(Owner)));
  return root;
}

it("never starts a second load while one is still in flight", async () => {
  let release!: () => void;
  mocks.getActivitySummary.mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve(summary);
    }),
  );
  const root = await mount();
  await act(async () => vi.advanceTimersByTime(3 * 60_000));
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(1);

  await act(async () => release());
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});

it("reads at once on reload, joining a read already in flight", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  let latest!: ReturnType<typeof useActivityOverview>;
  const root = createRoot(document.createElement("div"));
  function Probe() {
    latest = useActivityOverview();
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  let release!: () => void;
  mocks.getActivitySummary.mockReturnValueOnce(
    new Promise((resolve) => {
      release = () => resolve(summary);
    }),
  );
  let settled = 0;
  await act(async () => {
    void latest.reload().then(() => settled++);
    void latest.reload().then(() => settled++);
  });
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(2);
  expect(settled).toBe(0);
  await act(async () => release());
  expect(settled).toBe(2);
  await act(async () => root.unmount());
});

it("pauses polling while hidden and reloads once when shown again", async () => {
  const root = await mount();
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(1);

  hidden = true;
  await act(async () => vi.advanceTimersByTime(5 * 60_000));
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(1);

  hidden = false;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});

it("lists devices only while a summary device is unknown", async () => {
  const root = await mount();
  await act(async () => vi.advanceTimersByTimeAsync(2 * 60_000));
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(3);
  expect(mocks.listDevices).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

it("reports the first failure after a success, not every failed tick", async () => {
  mocks.getActivitySummary.mockResolvedValueOnce(summary).mockRejectedValue(new Error("down"));
  const root = await mount();
  // Async advance lets each tick settle before the next, so the in-flight guard never skips one.
  await act(async () => vi.advanceTimersByTimeAsync(3 * 60_000));
  expect(mocks.getActivitySummary).toHaveBeenCalledTimes(4);
  expect(mocks.reportAccountFailure).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

it("exposes cloud fallback to machines, stale retained cloud totals, recovery, and scope clear", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const localSummary = { today: 15, week: 40, month: 80, year: 120, last7Days: [] };
  const cloudSummary = {
    today: 30,
    week: 90,
    month: 200,
    year: 400,
    last7Days: [],
    perDevice: [
      { deviceId: "raw-id-alpha", today: 10, week: 30, month: 60, year: 100 },
      { deviceId: "raw-id-beta", today: 20, week: 60, month: 140, year: 300 },
    ],
  };
  mocks.machineRefs.mockReturnValue([{ id: "local", name: "This machine", local: true }]);
  mocks.loadCombinedActivity.mockResolvedValue({
    summary: localSummary,
    machines: [
      { id: "local", name: "This machine", local: true, status: "ok", totals: localSummary },
    ],
  });
  mocks.getActivitySummary
    .mockRejectedValueOnce(new Error("cloud down"))
    .mockResolvedValueOnce(cloudSummary)
    .mockRejectedValueOnce(new Error("cloud refresh failed"))
    .mockResolvedValueOnce(cloudSummary);
  mocks.listDevices.mockRejectedValue(new Error("devices unavailable"));

  let latest!: ActivityOverview;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Probe() {
    latest = useActivityOverview();
    return createElement(ActivitySources, { overview: latest });
  }

  try {
    // 1. Initial cloud failure falls back to machines and shows the actual scope note.
    await act(async () => root.render(createElement(Probe)));
    expect(latest.source).toBe("machines");
    expect(latest.fallback).toBe(true);
    expect(latest.stale).toBe(false);
    expect(latest.failed).toBe(false);
    expect(latest.summary?.today).toBe(15);
    expect(host.textContent).toContain("Account unavailable: This computer only");

    // 2. Cloud recovery clears fallback; missing device names localize without raw IDs.
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(latest.source).toBe("cloud");
    expect(latest.fallback).toBe(false);
    expect(latest.stale).toBe(false);
    expect(latest.summary?.today).toBe(30);
    expect(host.textContent).not.toContain("Account unavailable");
    expect(host.textContent).toContain("Unknown device");
    expect(host.textContent).not.toContain("raw-id-alpha");
    expect(host.textContent).not.toContain("raw-id-beta");

    // 3. Failed cloud refresh after success retains cloud totals and flags stale.
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(latest.source).toBe("cloud");
    expect(latest.fallback).toBe(false);
    expect(latest.stale).toBe(true);
    expect(latest.summary?.today).toBe(30);
    expect(host.textContent).toContain(
      "Could not refresh active time. Showing last loaded totals.",
    );

    // 4. Switching scope to machines clears cloud stale immediately.
    await act(async () => latest.setScope("machines"));
    expect(latest.scope).toBe("machines");
    expect(latest.source).toBe("machines");
    expect(latest.stale).toBe(false);
    expect(latest.fallback).toBe(false);
    expect(host.textContent).not.toContain("Could not refresh active time");

    // 5. Switching back to all recovers cleanly on success.
    await act(async () => latest.setScope("all"));
    expect(latest.source).toBe("cloud");
    expect(latest.stale).toBe(false);
    expect(latest.fallback).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("reports summary as unavailable instead of zero totals when cloud and every machine fail to answer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const emptySummary = { today: 0, week: 0, month: 0, year: 0, last7Days: [] };
  mocks.machineRefs.mockReturnValue([{ id: "local", name: "This machine", local: true }]);
  mocks.loadCombinedActivity.mockResolvedValue({
    summary: emptySummary,
    machines: [{ id: "local", name: "This machine", local: true, status: "unavailable" }],
  });
  mocks.getActivitySummary.mockRejectedValue(new Error("cloud down"));

  let latest!: ActivityOverview;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Probe() {
    latest = useActivityOverview();
    return createElement(ActivitySources, { overview: latest });
  }

  try {
    await act(async () => root.render(createElement(Probe)));
    expect(latest.summary).toBeNull();
    expect(latest.failed).toBe(true);
    expect(latest.fallback).toBe(false);
    expect(latest.stale).toBe(false);
    expect(host.textContent).not.toContain("This machine only");
    expect(host.textContent).not.toContain("This computer only");
    expect(host.textContent).not.toContain("Account unavailable");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
