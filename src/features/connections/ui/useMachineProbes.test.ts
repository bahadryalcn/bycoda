// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { remoteRequest } from "../model/connections";
import {
  applyRemoteConnection,
  notifyRemoteRecovered,
  recordRemoteConnection,
  resetRemoteHealth,
} from "../model/remoteHealth";
import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import { useMachineProbes } from "./useMachineProbes";

vi.mock("../model/connections", () => ({
  remoteRequest: vi.fn(),
  recordRemoteCapabilities: vi.fn(),
  reportRemoteMachineStatus: vi.fn(),
}));

const machines = [
  {
    id: "machine",
    environmentId: "environment",
    name: "Host",
    endpoint: "http://localhost:3021",
  },
];
const descriptor = {
  environmentId: "environment",
  providers: ["codex"],
  capabilities: ["workspace.run", "git.worktreeCreate"],
  buildIdentity: { buildId: "build" },
};

it("pauses probes while hidden and preserves unchanged result references on return", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let hidden = true;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const request = vi.mocked(remoteRequest).mockResolvedValue(descriptor);
  const root = createRoot(document.createElement("div"));
  let result!: ReturnType<typeof useMachineProbes>;
  function Probe() {
    result = useMachineProbes(machines, false);
    return null;
  }
  const setHidden = async (value: boolean) => {
    hidden = value;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };

  try {
    await act(async () => root.render(createElement(Probe)));
    expect(request).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    await setHidden(false);
    const first = result;
    expect(request).toHaveBeenCalledOnce();
    expect(first.status.machine).toBe("connected");

    await setHidden(true);
    expect(vi.getTimerCount()).toBe(0);
    await setHidden(false);
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(first.status);
    expect(result.versions).toBe(first.versions);
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("stops probing a machine whose background polling is suspended and probes again on manual reconnect", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRemoteHealth();
  saveRemoteAutoReconnect(false);
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const autoOff = "Machine is unreachable. Automatic reconnect is off; reconnect it yourself.";
  const request = vi.mocked(remoteRequest);
  request.mockReset();
  request.mockImplementation(async (machineId) => {
    if (machineId === "down-machine") {
      recordRemoteConnection("env-down-probe", autoOff);
      throw new Error(autoOff);
    }
    return { ...descriptor, environmentId: "env-ok-probe" };
  });
  const pair = [
    {
      id: "down-machine",
      environmentId: "env-down-probe",
      name: "Windows",
      endpoint: "ssh://owner@win",
      ssh: { target: "owner@win", remotePort: 3774 },
    },
    {
      id: "ok-machine",
      environmentId: "env-ok-probe",
      name: "Healthy",
      endpoint: "http://localhost:3021",
    },
  ];
  const root = createRoot(document.createElement("div"));
  function Probe() {
    useMachineProbes(pair, false);
    return null;
  }
  const callsFor = (id: string) => request.mock.calls.filter(([machineId]) => machineId === id);
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(callsFor("down-machine")).toHaveLength(1);
    expect(callsFor("ok-machine")).toHaveLength(1);

    // Over several 10s ticks, the healthy machine keeps probing while the suspended one stays quiet.
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(callsFor("down-machine")).toHaveLength(1);
    expect(callsFor("ok-machine").length).toBeGreaterThan(2);

    // Manual reconnect resumes probing for the recovered machine immediately.
    request.mockResolvedValue({ ...descriptor, environmentId: "env-down-probe" });
    await act(async () => notifyRemoteRecovered("env-down-probe"));
    expect(callsFor("down-machine")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
    saveRemoteAutoReconnect(true);
    resetRemoteHealth();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("drops Connected at once when the tunnel dies or is dialed again, before any check runs", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRemoteHealth();
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const request = vi.mocked(remoteRequest);
  request.mockReset();
  request.mockImplementation(async () => {
    recordRemoteConnection("environment");
    return descriptor;
  });
  const root = createRoot(document.createElement("div"));
  let result!: ReturnType<typeof useMachineProbes>;
  function Probe() {
    result = useMachineProbes(machines, false);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(result.status.machine).toBe("connected");
    await act(async () =>
      applyRemoteConnection("environment", {
        type: "tunnel-exit",
        exitCode: 255,
        stderr: "",
        at: Date.now(),
      }),
    );
    expect(result.status.machine).toBe("offline");

    await act(async () => notifyRemoteRecovered("environment"));
    expect(result.status.machine).toBe("connected");
    const connecting = "Machine is unreachable right now: a connection attempt is in progress.";
    request.mockImplementation(async () => {
      recordRemoteConnection("environment", connecting);
      throw connecting;
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(result.status.machine).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
    resetRemoteHealth();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("backs off failing and timing-out machines per machine without bypassing backoff on focus, and probes immediately on recovery", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRemoteHealth();
  saveRemoteAutoReconnect(true);
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const request = vi.mocked(remoteRequest);
  request.mockReset();
  request.mockImplementation(async (machineId) => {
    if (machineId === "offline-http") throw new Error("Machine is unreachable.");
    if (machineId === "slow-timeout") throw new Error("Host rejected request: [RPC_TIMEOUT]");
    return { ...descriptor, environmentId: "env-healthy-backoff" };
  });
  const list = [
    {
      id: "offline-http",
      environmentId: "env-offline-http",
      name: "Offline",
      endpoint: "https://offline.example",
    },
    {
      id: "slow-timeout",
      environmentId: "env-slow-timeout",
      name: "Slow",
      endpoint: "https://slow.example",
    },
    {
      id: "healthy-backoff",
      environmentId: "env-healthy-backoff",
      name: "Healthy",
      endpoint: "http://localhost:3021",
    },
  ];
  const root = createRoot(document.createElement("div"));
  function Probe() {
    useMachineProbes(list, false);
    return null;
  }
  const callsFor = (id: string) => request.mock.calls.filter(([machineId]) => machineId === id);
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(callsFor("offline-http")).toHaveLength(1);
    expect(callsFor("slow-timeout")).toHaveLength(1);
    expect(callsFor("healthy-backoff")).toHaveLength(1);

    // Focus wakes must not bypass per-machine failure backoff.
    for (let i = 0; i < 3; i++) {
      await act(async () => window.dispatchEvent(new Event("focus")));
    }
    expect(callsFor("offline-http")).toHaveLength(1);
    expect(callsFor("slow-timeout")).toHaveLength(1);

    // Over 60 s, failing machines back off (20 s, then 40 s -> 3 calls instead of 7 at 10 s flat).
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(callsFor("offline-http")).toHaveLength(3);
    expect(callsFor("slow-timeout")).toHaveLength(3);
    expect(callsFor("healthy-backoff").length).toBeGreaterThanOrEqual(7);

    // Recovery resets backoff and probes the recovered machine immediately.
    request.mockResolvedValue({ ...descriptor, environmentId: "env-offline-http" });
    await act(async () => notifyRemoteRecovered("env-offline-http"));
    expect(callsFor("offline-http")).toHaveLength(4);
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
    resetRemoteHealth();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
