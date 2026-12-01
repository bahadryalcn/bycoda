// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import type { HostSession, HostSessionSummary } from "../../../features/connections/model/protocol";
import { resetShownRunsForTests, shownRun } from "../control/shownRuns";
import { pruneClosedSnapshots, useRemoteHostSync } from "./useRemoteHostSync";

const none = vi.hoisted(() => () => () => undefined);
vi.mock("../../../features/providers/public/providerAccountHostSync", () => ({
  startProviderAccountHostSync: none,
}));
vi.mock("../../../features/sessions/model/modelEnabledHostSync", () => ({
  startModelEnabledHostSync: none,
}));
vi.mock("../../../features/sessions/model/machineProviderDefaultsSync", () => ({
  startMachineProviderDefaultsSync: none,
}));
vi.mock("../../../features/host-tools/public/bykitHostSync", () => ({ startBykitHostSync: none }));
vi.mock("../../../features/model-routing/public/rendererBootstrap", () => ({
  startRendererModelRoutingAfterPaint: none,
}));
vi.mock("../../../features/connections/model/useLocalHostReachable", () => ({
  useLocalHostReachable: () => ({ current: true }),
}));
vi.mock("../../../features/connections/model/useDesktopLive", () => ({ useDesktopLive: vi.fn() }));
vi.mock("../../../features/connections/model/ownerActivity", () => ({
  startOwnerActivityReports: none,
}));
vi.mock("../../../features/connections/model/localHost", async (original) => ({
  ...(await original<typeof import("../../../features/connections/model/localHost")>()),
  startLocalHostIndex: none,
}));
vi.mock("../../../features/connections/model/useSharedLocalQueues", () => ({
  useSharedLocalQueues: vi.fn(),
}));

it("forgets the last host snapshot of a closed tab and keeps the open ones", () => {
  const open = newSession("codex", "remote://env/repo");
  const closed = newSession("codex", "remote://env/repo");
  const snapshot = { revision: 1 } as HostSession;
  const snapshots = new Map([
    [open.id, snapshot],
    [closed.id, snapshot],
  ]);
  pruneClosedSnapshots(snapshots, [open]);
  expect([...snapshots.keys()]).toEqual([open.id]);
});

it("remembers the run of a shown snapshot and of fresh list rows, but not of cached ones", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionsStore([]);
  resetShownRunsForTests();
  let sync!: ReturnType<typeof useRemoteHostSync>;
  function Probe() {
    sync = useRemoteHostSync();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const row = (id: string, fresh: boolean) => ({
    project: "/shop",
    fresh,
    session: { id, status: "running", runId: `run-${id}`, updatedAt: 1 } as HostSessionSummary,
  });
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => sync.applyListedRunStates([row("fresh", true), row("cached", false)]));
    expect(shownRun("fresh")).toBe("run-fresh");
    expect(shownRun("cached")).toBeUndefined();
    const snapshot = {
      session: { id: "on-host" },
      status: "running",
      runId: "run-pane",
      updatedAt: 1,
    } as HostSession;
    await act(async () => sync.onRemoteSnapshot("tab", snapshot));
    expect(shownRun("on-host")).toBe("run-pane");
  } finally {
    await act(async () => root.unmount());
    resetShownRunsForTests();
    vi.unstubAllGlobals();
  }
});
