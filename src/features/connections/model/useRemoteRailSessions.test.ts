// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { recordRemoteCapabilities, useRemoteRailSessions } from "./connections";
import { clearLocalHostMachine, setLocalHostMachine } from "./localHostState";
import { applyRemoteConnection, notifyRemoteRecovered, resetRemoteHealth } from "./remoteHealth";
import { type MachineChannelListener, subscribeRemoteMachineChannel } from "./remoteMachineChannel";
import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import { rememberRemoteProject, remoteProjectKey } from "./remoteProjects";
import { startRailPoller } from "./remoteRailPoller";
import type { HostProject, RemoteMachine } from "./protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./remoteMachineChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./remoteMachineChannel")>()),
  subscribeRemoteMachineChannel: vi.fn(),
}));
vi.mock("./remoteRailPoller", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./remoteRailPoller")>()),
  startRailPoller: vi.fn(),
}));

const machine: RemoteMachine = {
  id: "rail-host",
  name: "Office",
  endpoint: "ssh://owner@office",
  environmentId: "rail-env",
  ssh: { target: "owner@office", remotePort: 7000 },
};
let inventory: RemoteMachine[] = [];
const stopPoller = vi.fn();

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  inventory = [machine];
  stopPoller.mockClear();
  vi.mocked(startRailPoller).mockReset().mockReturnValue(stopPoller);
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "remote_machines") return inventory.map((entry) => ({ ...entry }));
      if (command === "remote_request" && (args as { method?: string }).method === "sessions.list")
        return [];
    });
});

it("keeps a capable rail project's machine subscription until its route changes", async () => {
  const capable = { ...machine, id: "capable-host", environmentId: "capable-env" };
  inventory = [capable];
  recordRemoteCapabilities(capable.environmentId, ["machine.changes"]);
  rememberRemoteProject(capable.environmentId, { id: "project-2", cwd: "/repo" } as HostProject);
  const project = remoteProjectKey(capable.environmentId, "/repo");
  const root = createRoot(document.createElement("div"));
  const release = vi.fn();
  const subscribe = vi.mocked(subscribeRemoteMachineChannel).mockReset().mockReturnValue(release);
  function Probe() {
    useRemoteRailSessions([project]);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(startRailPoller).not.toHaveBeenCalled();
    await refreshInventory();
    inventory = [{ ...capable, name: "Renamed" }];
    await refreshInventory();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    inventory = [{ ...capable, ssh: { target: "owner@new", remotePort: 7000 } }];
    await refreshInventory();
    expect(release).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});
afterEach(() => vi.unstubAllGlobals());

async function refreshInventory() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
}

it("keeps rail pollers running for an equivalent machine inventory and restarts them for a real route change", async () => {
  rememberRemoteProject("rail-env", { id: "project-1", cwd: "/repo" } as HostProject);
  const project = remoteProjectKey("rail-env", "/repo");
  const root = createRoot(document.createElement("div"));
  function Probe() {
    useRemoteRailSessions([project]);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(startRailPoller).toHaveBeenCalledTimes(1);

    // Window focus re-reads an identical list: a new array, the same machines.
    await refreshInventory();
    expect(startRailPoller).toHaveBeenCalledTimes(1);
    expect(stopPoller).not.toHaveBeenCalled();

    // A rename and an unrelated machine do not change how this project's machine is reached.
    inventory = [
      { ...machine, name: "Office laptop" },
      { id: "other", name: "Other", endpoint: "ssh://owner@other", environmentId: "other-env" },
    ];
    await refreshInventory();
    expect(startRailPoller).toHaveBeenCalledTimes(1);
    expect(stopPoller).not.toHaveBeenCalled();

    // A changed route is a different machine to reach: the poller restarts once.
    inventory = [{ ...machine, ssh: { target: "owner@replacement", remotePort: 7000 } }];
    await refreshInventory();
    expect(startRailPoller).toHaveBeenCalledTimes(2);
    expect(stopPoller).toHaveBeenCalledTimes(1);

    // So does a changed Host identity: the project's machine is no longer listed, then returns.
    inventory = [];
    await refreshInventory();
    expect(stopPoller).toHaveBeenCalledTimes(2);
    inventory = [{ ...machine, ssh: { target: "owner@replacement", remotePort: 7000 } }];
    await refreshInventory();
    expect(startRailPoller).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
  }
});

it("shows each project's last known list on the first render and while its machine is unknown", async () => {
  rememberRemoteProject("rail-env", { id: "project-1", cwd: "/repo" } as HostProject);
  const project = remoteProjectKey("rail-env", "/repo");
  localStorage.setItem(
    `bycoda.remote-history.v2:${project}`,
    JSON.stringify([{ id: "cached", title: "Cached", status: "running", needsInput: true }]),
  );
  inventory = [];
  const root = createRoot(document.createElement("div"));
  const seen: ReturnType<typeof useRemoteRailSessions>[] = [];
  function Probe() {
    seen.push(useRemoteRailSessions([project]));
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    // The very first render already has the cached row; no machine is known, so none is fresh.
    expect(seen[0].sessions.map((row) => row.session.id)).toEqual(["cached"]);
    const last = seen.at(-1)!;
    expect(last.sessions.map((row) => row.session.id)).toEqual(["cached"]);
    expect(last.sessions[0].fresh).toBe(false);
    // Nothing in a cached list counts as running or waiting.
    expect(last.sessions[0].session.status).toBe("idle");
    expect(last.sessions[0].session.needsInput).toBe(false);
    expect(last.freshProjects).toEqual([]);
  } finally {
    act(() => root.unmount());
  }
});

it("drops a removed remote project's rows when only local folders remain on the rail", async () => {
  rememberRemoteProject("rail-env", { id: "project-1", cwd: "/repo" } as HostProject);
  const project = remoteProjectKey("rail-env", "/repo");
  localStorage.setItem(
    `bycoda.remote-history.v2:${project}`,
    JSON.stringify([{ id: "cached", title: "Cached", status: "idle" }]),
  );
  setLocalHostMachine({
    id: "local-host",
    name: "This computer",
    endpoint: "local",
    environmentId: "local-env",
  });
  const root = createRoot(document.createElement("div"));
  let latest: ReturnType<typeof useRemoteRailSessions> | undefined;
  function Probe({ projects }: { projects: string[] }) {
    latest = useRemoteRailSessions(projects);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe, { projects: [project, "~"] })));
    expect(latest?.sessions.map((row) => row.session.id)).toEqual(["cached"]);
    // The remote project leaves the rail; the local Host's list has not been read yet.
    await act(async () => root.render(createElement(Probe, { projects: ["~"] })));
    expect(latest?.sessions).toEqual([]);
  } finally {
    act(() => root.unmount());
    clearLocalHostMachine();
  }
});

it("marks live rail rows untrusted on tunnel exit and skips initial sessions.list while polling is suspended", async () => {
  resetRemoteHealth();
  saveRemoteAutoReconnect(false);
  const capable = { ...machine, id: "suspended-rail-host", environmentId: "suspended-rail-env" };
  inventory = [capable];
  recordRemoteCapabilities(capable.environmentId, ["machine.changes"]);
  rememberRemoteProject(capable.environmentId, {
    id: "project-suspended",
    cwd: "/repo-suspended",
  } as HostProject);
  const project = remoteProjectKey(capable.environmentId, "/repo-suspended");
  let channelListener: MachineChannelListener | undefined;
  vi.mocked(subscribeRemoteMachineChannel)
    .mockReset()
    .mockImplementation((_machineId, _demand, listener) => {
      channelListener = listener;
      return vi.fn();
    });
  let listCalls = 0;
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "remote_machines") return inventory.map((entry) => ({ ...entry }));
      if (
        command === "remote_request" &&
        (args as { method?: string }).method === "sessions.list"
      ) {
        listCalls += 1;
        return [{ id: "live-1", title: "Live", status: "running" }];
      }
    });
  const root = createRoot(document.createElement("div"));
  let latest: ReturnType<typeof useRemoteRailSessions> | undefined;
  function Probe() {
    latest = useRemoteRailSessions([project]);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(listCalls).toBe(1);
    expect(latest?.sessions[0]?.fresh).toBe(true);
    expect(latest?.sessions[0]?.session.status).toBe("running");

    // Tunnel drops with automatic reconnect off -> row becomes untrusted immediately.
    await act(async () =>
      applyRemoteConnection(capable.environmentId, {
        type: "tunnel-exit",
        exitCode: 255,
        stderr: "",
        at: Date.now(),
      }),
    );
    expect(latest?.sessions[0]?.fresh).toBe(false);
    expect(latest?.sessions[0]?.session.status).toBe("idle");

    // Manual reconnect clears suspension; the next reset delivery reloads sessions.list.
    await act(async () => {
      notifyRemoteRecovered(capable.environmentId);
      await channelListener?.({
        instanceId: "restarted",
        reset: true,
        sessions: [],
        projects: [],
      });
    });
    expect(listCalls).toBe(2);
    expect(latest?.sessions[0]?.fresh).toBe(true);
  } finally {
    act(() => root.unmount());
    saveRemoteAutoReconnect(true);
    resetRemoteHealth();
  }
});
