// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import {
  getShellSessions,
  resetSessionsStore,
  useShellSessions,
} from "../../../features/sessions/model/sessionsStore";
import { rememberRemoteSession } from "../../../features/connections/model/connections";
import { projectlessMachineProject } from "../../../features/connections/model/sessionMachineTarget";
import type { HostSession, HostSessionSummary } from "../../../features/connections/model/protocol";
import { useLockSnapshot } from "../../../features/group-lock/hooks/useGroupLock";
import { newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { resetShownRunsForTests, shownRun } from "../control/shownRuns";
import { useLiveAgentStatus } from "../derived/useSessionStatusSets";
import { pruneClosedSnapshots, useRemoteHostSync } from "./useRemoteHostSync";

const none = vi.hoisted(() => () => () => undefined);
vi.mock("../../../features/providers/public/providerAccountHostSync", () => ({
  startProviderAccountHostSync: none,
}));
vi.mock("../../../features/sessions/model/modelEnabledHostSync", () => ({
  startModelEnabledHostSync: none,
}));
vi.mock("../../../features/skills/public/skillGroups", async (original) => ({
  ...(await original<typeof import("../../../features/skills/public/skillGroups")>()),
  startSkillGroupsHostSync: none,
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
vi.mock("../../model/useWindowLiveAgents", () => ({
  useWindowLiveAgents: (agents: unknown) => agents,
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

it("keeps Host waits in navigation with Activity hidden and clears them when the Host resumes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const project = "remote://wait-host/shop";
  const row = {
    project,
    fresh: true,
    session: {
      id: "wait-host-session",
      title: "Review changes",
      harness: "codex",
      status: "running",
      updatedAt: 1,
    } as HostSessionSummary,
  };
  const empty = [] as const;
  const emptySessions: ReturnType<typeof useShellSessions> = [];
  const emptyTabs: WorkspaceTab[] = [];
  const unseen = new Set<string>();
  const listedInputs = new Map();
  const projectedRemoteHostIds = new Map<string, string>();
  let activity!: ReturnType<typeof useLiveAgentStatus>;
  function Probe({ waiting }: { waiting: boolean }) {
    const summary = waiting
      ? {
          ...row,
          session: { ...row.session, waiting: { kind: "delegated" as const, count: 2, since: 1 } },
        }
      : row;
    activity = useLiveAgentStatus({
      sessions: emptySessions,
      tabs: emptyTabs,
      listedRemoteSessions: empty,
      listedLocalSessions: empty,
      listedInputs,
      projectedRemoteHostIds,
      unseenFinishedIds: unseen,
      unopenedRemote: [summary],
      remoteUnseenFinishedIds: unseen,
      lockSnapshot: useLockSnapshot(),
      liveAgentsEnabled: false,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { waiting: true })));
    expect(activity.liveAgents).toEqual([]);
    expect(activity.waitingPaths).toEqual([project]);
    await act(async () => root.render(createElement(Probe, { waiting: false })));
    expect(activity.waitingPaths).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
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

it.each(["snapshot", "list"])(
  "advertises the new owner of a Host session after %s projection",
  async (source) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const environment = "activity-test-host";
    const project = projectlessMachineProject(environment);
    const first = { ...newSession("claude", "~"), remoteExecutionEnvironmentId: environment };
    const second = { ...newSession("codex", "~"), remoteExecutionEnvironmentId: environment };
    const creating = {
      ...newSession("codex", "~"),
      remoteExecutionEnvironmentId: environment,
      busy: true,
    };
    const tabs = [newTab(first.id), newTab(second.id), newTab(creating.id)];
    const hostSessionId = "retargeted-session";
    const otherHostSessionId = "another-session";
    const otherRow = {
      fresh: true,
      project: project.key,
      session: {
        id: otherHostSessionId,
        title: "Separate running conversation",
        harness: "grok",
        status: "running",
        updatedAt: 2,
      } as HostSessionSummary,
    };
    const empty = [] as const;
    const unseen = new Set<string>();
    let sync!: ReturnType<typeof useRemoteHostSync>;
    let activity!: ReturnType<typeof useLiveAgentStatus>;
    function Probe({ listed = empty }: { listed?: readonly (typeof otherRow)[] }) {
      sync = useRemoteHostSync();
      activity = useLiveAgentStatus({
        sessions: useShellSessions(),
        tabs,
        listedRemoteSessions: listed,
        listedLocalSessions: empty,
        listedInputs: sync.listedInputs,
        projectedRemoteHostIds: sync.projectedRemoteHostIds,
        unseenFinishedIds: unseen,
        unopenedRemote: empty,
        remoteUnseenFinishedIds: unseen,
        lockSnapshot: useLockSnapshot(),
        liveAgentsEnabled: true,
      });
      return null;
    }
    const running = (harness: "claude" | "codex" | "grok", id = hostSessionId) =>
      ({
        session: { ...newSession(harness, project.cwd), id },
        projectId: project.projectId,
        status: "running",
        updatedAt: 1,
      }) as HostSession;
    const root = createRoot(document.createElement("div"));
    resetSessionsStore([first, second, creating]);
    rememberRemoteSession(first.id, hostSessionId);
    try {
      await act(async () => root.render(createElement(Probe)));
      await act(async () => {
        if (source === "snapshot") sync.onRemoteSnapshot(first.id, running("claude"));
        else
          sync.applyListedRunStates([
            { ...otherRow, session: { ...otherRow.session, id: hostSessionId, harness: "claude" } },
          ]);
      });
      expect(activity.stableLiveAgents.map((agent) => agent.id)).toEqual([first.id, creating.id]);
      const firstProjection = getShellSessions().find((session) => session.id === first.id);

      await act(async () => rememberRemoteSession(second.id, hostSessionId));
      expect(activity.stableLiveAgents.map((agent) => agent.id)).toEqual([creating.id]);

      await act(async () => sync.onRemoteSnapshot(second.id, running("codex")));
      expect(activity.stableLiveAgents.map((agent) => agent.id)).toEqual([second.id, creating.id]);
      expect(activity.ownedLiveSessionKeys).not.toHaveProperty(first.id);
      expect(activity.ownedLiveSessionKeys).toHaveProperty(second.id, hostSessionId);
      expect(getShellSessions().find((session) => session.id === first.id)).toBe(firstProjection);

      await act(async () => {
        rememberRemoteSession(second.id, otherHostSessionId);
        sync.applyListedRunStates([otherRow]);
        root.render(createElement(Probe, { listed: [otherRow] }));
      });
      expect(activity.stableLiveAgents.map(({ id }) => id)).toEqual([
        creating.id,
        otherHostSessionId,
      ]);
      expect(activity.stableLiveAgents[1]).toMatchObject({
        harness: "grok",
        title: otherRow.session.title,
      });
      expect(activity.ownedLiveSessionKeys).not.toHaveProperty(second.id);

      await act(async () => sync.onRemoteSnapshot(second.id, running("grok", otherHostSessionId)));
      expect(activity.stableLiveAgents.map((agent) => agent.id)).toEqual([second.id, creating.id]);
      expect(activity.ownedLiveSessionKeys).toHaveProperty(second.id, otherHostSessionId);
    } finally {
      await act(async () => root.unmount());
      rememberRemoteSession(first.id);
      rememberRemoteSession(second.id);
      resetSessionsStore([]);
      vi.unstubAllGlobals();
    }
  },
);
