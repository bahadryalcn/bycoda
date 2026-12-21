// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));

import {
  adoptRemoteMachineInventory,
  loadRemoteCapabilities,
  recordRemoteCapabilities,
  remoteMachineFor,
} from "./connections";
import { remoteSupports, useRemoteSupports, GIT_ACTIONS } from "./remoteCapabilities";
import { applyRemoteConnection, notifyRemoteRecovered, resetRemoteHealth } from "./remoteHealth";
import { remotePath } from "./remoteProjects";

it("is always supported on this computer", () => {
  expect(remoteSupports("/Users/me/repo", GIT_ACTIONS)).toBe(true);
});

it("tells an old host from a new one, and unknown from both", () => {
  const project = remotePath("env-a", "/Users/me/repo");
  expect(remoteSupports(project, GIT_ACTIONS)).toBeUndefined();
  recordRemoteCapabilities("env-a", ["workspace.run", "git.index"]);
  expect(remoteSupports(project, GIT_ACTIONS)).toBe(false);
  recordRemoteCapabilities("env-a", ["workspace.run", "git.index", GIT_ACTIONS]);
  expect(remoteSupports(project, GIT_ACTIONS)).toBe(true);
  // A host that advertises nothing at all is old, not unknown.
  recordRemoteCapabilities("env-b", undefined);
  expect(remoteSupports(remotePath("env-b", "/x"), GIT_ACTIONS)).toBe(false);
});

// #1858: a capability change on one machine restarted every machine's rail channels.
it("keys session effects only on the capabilities they read, for the machines they reach", async () => {
  const { sessionCapabilityKey } = await import("./connections");
  recordRemoteCapabilities("env-k1", ["machine.changes"]);
  recordRemoteCapabilities("env-k2", ["workspace.run"]);
  const key = sessionCapabilityKey(["env-k1"]);
  recordRemoteCapabilities("env-k2", ["workspace.run", "group.lock"]);
  recordRemoteCapabilities("env-k1", ["machine.changes", "group.lock"]);
  expect(sessionCapabilityKey(["env-k1"])).toBe(key);
  recordRemoteCapabilities("env-k1", ["machine.changes", "transport.ws.sessions.v2"]);
  expect(sessionCapabilityKey(["env-k1"])).not.toBe(key);
});

it("reads capabilities from the machine", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "remote_machines")
      return [{ id: "m1", name: "Mac", endpoint: "", environmentId: "env-c" }];
    if (command === "remote_request") return { capabilities: [GIT_ACTIONS] };
    throw new Error(command);
  });
  expect(await remoteMachineFor("env-c")).toMatchObject({ id: "m1" });
  expect(await loadRemoteCapabilities("env-c")).toEqual([GIT_ACTIONS]);
  expect(remoteSupports(remotePath("env-c", "/x"), GIT_ACTIONS)).toBe(true);
});

it("reuses a young describe answer and asks again after the TTL or an invalidation", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  const { invalidateRemoteCapabilities, REMOTE_CAPABILITIES_TTL_MS } =
    await import("./connections");
  vi.useFakeTimers();
  try {
    let describes = 0;
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "remote_machines")
        return [{ id: "m1", name: "Mac", endpoint: "", environmentId: "env-c" }];
      if (command === "remote_request") {
        describes++;
        return { capabilities: ["a"] };
      }
      throw new Error(command);
    });
    // env-c is the machine the previous test already loaded into the list.
    invalidateRemoteCapabilities("env-c");
    await loadRemoteCapabilities("env-c");
    await loadRemoteCapabilities("env-c");
    expect(describes).toBe(1);
    invalidateRemoteCapabilities("env-c");
    await loadRemoteCapabilities("env-c");
    expect(describes).toBe(2);
    vi.advanceTimersByTime(REMOTE_CAPABILITIES_TTL_MS + 1);
    await loadRemoteCapabilities("env-c");
    expect(describes).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});

it("shares one describe between concurrent callers and reuses it within the TTL", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  const { describeRemoteHost, invalidateRemoteCapabilities, REMOTE_CAPABILITIES_TTL_MS } =
    await import("./connections");
  vi.useFakeTimers();
  try {
    let describes = 0;
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "remote_machines")
        return [{ id: "m1", name: "Mac", endpoint: "", environmentId: "env-c" }];
      if (command === "remote_request") {
        describes++;
        return { environmentId: "env-c", name: "Mac", capabilities: ["a"] };
      }
      throw new Error(command);
    });
    await remoteMachineFor("env-c");
    invalidateRemoteCapabilities("env-c");
    const machine = { id: "m1", environmentId: "env-c" };
    const [one, two] = await Promise.all([
      describeRemoteHost(machine),
      describeRemoteHost(machine),
    ]);
    expect(one).toBe(two);
    expect(describes).toBe(1);
    await describeRemoteHost(machine);
    expect(describes).toBe(1);
    await describeRemoteHost(machine, { fresh: true });
    expect(describes).toBe(2);
    vi.advanceTimersByTime(REMOTE_CAPABILITIES_TTL_MS + 1);
    await describeRemoteHost(machine);
    expect(describes).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});

it("pauses passive capability probes in useRemoteSupports while tunnel is closed and resumes on its own recovery", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRemoteHealth();
  adoptRemoteMachineInventory([
    { id: "m-susp", name: "Win", endpoint: "", environmentId: "env-susp" },
  ]);
  let describes = 0;
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "remote_machines")
      return [{ id: "m-susp", name: "Win", endpoint: "", environmentId: "env-susp" }];
    if (command === "remote_request") {
      describes++;
      return { environmentId: "env-susp", name: "Win", capabilities: [GIT_ACTIONS] };
    }
    throw new Error(command);
  });
  applyRemoteConnection("env-susp", {
    type: "tunnel-exit",
    exitCode: 255,
    stderr: "probe failed",
    at: Date.now(),
  });
  const root = createRoot(document.createElement("div"));
  let supported: boolean | undefined;
  function Probe() {
    supported = useRemoteSupports(remotePath("env-susp", "/repo"), GIT_ACTIONS);
    return null;
  }
  try {
    await act(async () => {
      root.render(createElement(Probe));
    });
    expect(describes).toBe(0);
    expect(supported).toBeUndefined();

    // Another machine recovering must not wake a suspended machine's capability probe.
    await act(async () => {
      notifyRemoteRecovered("env-other");
    });
    expect(describes).toBe(0);

    // Recovering this machine resumes capability discovery automatically.
    await act(async () => {
      notifyRemoteRecovered("env-susp");
    });
    await vi.waitFor(() => {
      expect(describes).toBe(1);
      expect(supported).toBe(true);
    });
  } finally {
    act(() => root.unmount());
    resetRemoteHealth();
    vi.unstubAllGlobals();
  }
});

it("dedupes concurrent passive describes behind an active fresh dial or provider probe without delaying fresh probes", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  const { describeRemoteHost, invalidateRemoteCapabilities, remoteRequest } =
    await import("./connections");
  const { REMOTE_PROVIDERS } = await import("./protocol");
  const machine = {
    id: "m-dedupe",
    name: "Mac",
    endpoint: "ssh://owner@mac",
    environmentId: "env-dedupe",
    ssh: { target: "owner@mac", remotePort: 3774 },
  };
  adoptRemoteMachineInventory([machine]);
  invalidateRemoteCapabilities(machine.environmentId);
  const firstDial = Promise.withResolvers<{
    environmentId: string;
    name: string;
    capabilities: string[];
    providers: string[];
  }>();
  const describes: Array<{ fresh?: boolean; params?: unknown }> = [];
  vi.mocked(invoke).mockImplementation(async (command: string, args: unknown) => {
    if (command === "remote_request") {
      const call = args as { method?: string; fresh?: boolean; params?: unknown };
      if (call.method === "environment.describe") {
        describes.push({ fresh: call.fresh, params: call.params });
        return firstDial.promise;
      }
    }
    throw new Error(command);
  });

  // A fresh reconnect dial starts; passive describe and capability reads join it instead of racing SSH.
  const reconnectDial = remoteRequest(machine.id, "environment.describe", {}, true);
  const passiveA = describeRemoteHost(machine);
  const passiveB = loadRemoteCapabilities(machine.environmentId);
  expect(describes).toHaveLength(1);
  expect(describes[0]?.fresh).toBe(true);

  firstDial.resolve({
    environmentId: machine.environmentId,
    name: "Mac",
    capabilities: ["machine.changes"],
    providers: ["codex"],
  });
  await Promise.all([reconnectDial, passiveA, passiveB]);
  expect(describes).toHaveLength(1);

  // Passive default describe also joins an in-flight REMOTE_PROVIDERS probe; a manual fresh dial starts immediately.
  invalidateRemoteCapabilities(machine.environmentId);
  const providerProbe = Promise.withResolvers<{
    environmentId: string;
    name: string;
    capabilities: string[];
    providers: string[];
  }>();
  const manualDial = Promise.withResolvers<{
    environmentId: string;
    name: string;
    capabilities: string[];
    providers: string[];
  }>();
  let nextResolve = 0;
  vi.mocked(invoke).mockImplementation(async (command: string, args: unknown) => {
    if (command === "remote_request") {
      const call = args as { method?: string; fresh?: boolean; params?: unknown };
      if (call.method === "environment.describe") {
        describes.push({ fresh: call.fresh, params: call.params });
        return nextResolve++ === 0 ? providerProbe.promise : manualDial.promise;
      }
    }
    throw new Error(command);
  });

  const probeReq = remoteRequest(machine.id, "environment.describe", {
    supportedProviders: REMOTE_PROVIDERS,
  });
  const passiveDefault = describeRemoteHost(machine);
  expect(describes).toHaveLength(2);
  const manualFresh = describeRemoteHost(machine, { fresh: true, userInitiated: true });
  expect(describes).toHaveLength(3);
  expect(describes[2]?.fresh).toBe(true);

  manualDial.resolve({
    environmentId: machine.environmentId,
    name: "New name",
    capabilities: ["machine.changes"],
    providers: ["codex"],
  });
  await manualFresh;
  providerProbe.resolve({
    environmentId: machine.environmentId,
    name: "Mac",
    capabilities: ["machine.changes"],
    providers: ["codex", "cursor"],
  });
  const [full, legacy] = await Promise.all([probeReq, passiveDefault, manualFresh]);
  expect(full).toMatchObject({ providers: ["codex", "cursor"] });
  expect(legacy.providers).toEqual(["codex"]);
  expect(await describeRemoteHost(machine)).toMatchObject({
    name: "New name",
    providers: ["codex"],
  });
  adoptRemoteMachineInventory([]);
});
