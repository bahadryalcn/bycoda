// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  adoptRemoteMachineInventory,
  savedMachineForEnvironment,
  useRemoteMachineOnline,
  useRemoteMachines,
} from "./connections";
import { focusMachine } from "./machineFocus";
import { notifyRemoteRecovered, resetRemoteHealth } from "./remoteHealth";
import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import type { RemoteMachine } from "./protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("distinguishes a failed initial load and retains canonical IDs after a failed refresh", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const machine: RemoteMachine = {
    id: "host-1",
    name: "Machine",
    endpoint: "ssh://owner@host",
    environmentId: "env-1",
  };
  vi.mocked(invoke).mockRejectedValueOnce(new Error("load failed"));
  const container = document.createElement("div");
  const root = createRoot(container);
  let latest: ReturnType<typeof useRemoteMachines>;
  function Probe() {
    latest = useRemoteMachines();
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(latest!.loaded).toBe(false);
    expect(latest!.loading).toBe(false);
    expect(latest!.error).toBe("load failed");
    vi.mocked(invoke).mockResolvedValueOnce([machine]);
    await act(async () => latest!.refresh());
    expect(latest!.loaded).toBe(true);
    expect(latest!.error).toBeUndefined();
    expect(latest!.machines).toEqual([machine]);
    vi.mocked(invoke).mockRejectedValueOnce(new Error("refresh failed"));
    await act(async () => latest!.refresh());
    expect(latest!.loaded).toBe(true);
    expect(latest!.error).toBe("refresh failed");
    expect(latest!.machines[0]).toBe(machine);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("retries an initial machine inventory failure automatically without opening connections", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(invoke)
    .mockReset()
    .mockRejectedValueOnce(new Error("temporarily unavailable"))
    .mockResolvedValue([]);
  const root = createRoot(document.createElement("div"));
  let latest!: ReturnType<typeof useRemoteMachines>;
  function Probe() {
    latest = useRemoteMachines();
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(latest.error).toContain("unavailable");
    await act(async () => vi.advanceTimersByTimeAsync(6_000));
    expect(latest.error).toBeUndefined();
    expect(latest.loaded).toBe(true);
    expect(vi.mocked(invoke).mock.calls.every((call) => call[0] === "remote_machines")).toBe(true);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shares one machine read between instances and does not re-render for an unchanged list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const machine: RemoteMachine = {
    id: "host-2",
    name: "Shared",
    endpoint: "ssh://owner@shared",
    environmentId: "env-2",
  };
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async () => [{ ...machine }]);
  const root = createRoot(document.createElement("div"));
  let renders = 0;
  const seen: Array<ReturnType<typeof useRemoteMachines>> = [];
  function Probe({ index }: { index: number }) {
    seen[index] = useRemoteMachines();
    renders += 1;
    return null;
  }
  try {
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(Probe, { index: 0 }),
          createElement(Probe, { index: 1 }),
        ),
      ),
    );
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
    expect(seen[0].machines).toEqual([machine]);
    expect(seen[1].machines).toBe(seen[0].machines);
    const settledRenders = renders;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(2);
    expect(renders).toBe(settledRenders);
    expect(seen[0].loading).toBe(false);
    expect(seen[1].machines).toBe(seen[0].machines);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("ignores an older inventory reply after a newer refresh and retains the newer route on failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const machine: RemoteMachine = {
    id: "racing-host",
    name: "Machine",
    endpoint: "ssh://owner@old",
    environmentId: "racing-env",
  };
  const replacement = { ...machine, endpoint: "ssh://owner@new" };
  let finishOlder!: (machines: RemoteMachine[]) => void;
  vi.mocked(invoke)
    .mockReset()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOlder = resolve;
        }),
    )
    .mockResolvedValueOnce([replacement]);
  const root = createRoot(document.createElement("div"));
  let latest!: ReturnType<typeof useRemoteMachines>;
  function Probe() {
    latest = useRemoteMachines();
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => latest.refresh());
    expect(latest.machines).toEqual([replacement]);
    await act(async () => finishOlder([machine]));
    expect(latest.machines).toEqual([replacement]);
    expect(savedMachineForEnvironment(machine.environmentId)).toEqual(replacement);
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Inventory unavailable"));
    await act(async () => latest.refresh());
    expect(latest.error).toBe("Inventory unavailable");
    expect(latest.machines).toEqual([replacement]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("pauses offline and hidden status checks and catches up when visible", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const machine = {
    id: "status-host",
    name: "Status probe",
    endpoint: "ssh://owner@status",
    environmentId: "status-env",
  };
  adoptRemoteMachineInventory([machine]);
  const read = vi.fn().mockResolvedValue({ environmentId: machine.environmentId });
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "remote_request") return read(args);
    });
  const root = createRoot(document.createElement("div"));
  function Probe() {
    useRemoteMachineOnline(machine.id);
    return null;
  }
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(read).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ method: "environment.describe" }));
    hidden.mockReturnValue(true);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await advance(60_000);
    expect(read).toHaveBeenCalledOnce();
    read.mockRejectedValueOnce("SSH connection failed");
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(read).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(true);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    online.mockReturnValue(false);
    const releaseFocus = focusMachine(machine.environmentId);
    releaseFocus();
    await advance(5 * 60_000);
    expect(read).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(read).toHaveBeenCalledTimes(2);
    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    online.mockRestore();
    hidden.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("stops repeating environment.describe after AUTO_RECONNECT_OFF when automatic reconnect is off and resumes after manual reconnect", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  resetRemoteHealth();
  saveRemoteAutoReconnect(false);
  const autoOff = "Machine is unreachable. Automatic reconnect is off; reconnect it yourself.";
  const machine: RemoteMachine = {
    id: "win-host-auto-off",
    name: "Windows",
    endpoint: "ssh://owner@win",
    environmentId: "env-win-auto-off",
    ssh: { target: "owner@win", remotePort: 3774 },
  };
  adoptRemoteMachineInventory([machine]);
  const read = vi
    .fn()
    .mockResolvedValueOnce({ environmentId: machine.environmentId })
    .mockRejectedValueOnce(autoOff)
    .mockResolvedValue({ environmentId: machine.environmentId });
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "remote_request") return read(args);
    });
  const root = createRoot(document.createElement("div"));
  let latestOnline: boolean | undefined;
  function Probe() {
    latestOnline = useRemoteMachineOnline(machine.id);
    return null;
  }
  const releaseFocus = focusMachine(machine.environmentId);
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(read).toHaveBeenCalledTimes(1);
    expect(latestOnline).toBe(true);

    // Host restarts and SSH tunnel drops -> next status poll gets AUTO_RECONNECT_OFF.
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(latestOnline).toBe(false);

    // For an hour, timers, focus, visibility and online events must not repeat environment.describe.
    await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(read).toHaveBeenCalledTimes(2);

    // Explicit manual reconnect recovers the machine and immediately resumes status polling.
    await act(async () => notifyRemoteRecovered(machine.environmentId));
    expect(read).toHaveBeenCalledTimes(3);
    expect(latestOnline).toBe(true);
  } finally {
    releaseFocus();
    act(() => root.unmount());
    saveRemoteAutoReconnect(true);
    resetRemoteHealth();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("dedupes status checks with concurrent startup describes, ignores focus bounces on unfocused down machines, and reuses fresh reconnect descriptors", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  resetRemoteHealth();
  const { describeRemoteHost, invalidateRemoteCapabilities, remoteRequest } =
    await import("./connections");
  const machine: RemoteMachine = {
    id: "dedupe-status-host",
    name: "Remote Mac",
    endpoint: "ssh://owner@mac",
    environmentId: "env-dedupe-status",
    ssh: { target: "owner@mac", remotePort: 3774 },
  };
  adoptRemoteMachineInventory([machine]);
  invalidateRemoteCapabilities(machine.environmentId);
  let describeCalls = 0;
  let nextResult: () => Promise<unknown> = async () => ({
    environmentId: machine.environmentId,
    name: machine.name,
    capabilities: ["machine.changes"],
    providers: ["codex"],
  });
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (
        command === "remote_request" &&
        (args as { method?: string }).method === "environment.describe"
      ) {
        describeCalls++;
        return nextResult();
      }
    });
  const root = createRoot(document.createElement("div"));
  let latestOnline: boolean | undefined;
  function Probe() {
    latestOnline = useRemoteMachineOnline(machine.id);
    return null;
  }
  try {
    // Startup status watcher and concurrent describeRemoteHost share one wire request.
    const startup = Promise.withResolvers<unknown>();
    nextResult = () => startup.promise;
    await act(async () => root.render(createElement(Probe)));
    const capabilityRead = describeRemoteHost(machine);
    expect(describeCalls).toBe(1);
    startup.resolve({
      environmentId: machine.environmentId,
      name: machine.name,
      capabilities: ["machine.changes"],
      providers: ["codex"],
    });
    await act(async () => {
      await capabilityRead;
    });
    expect(describeCalls).toBe(1);
    expect(latestOnline).toBe(true);

    // Rapid focus bounces within 10s do not trigger duplicate status describes.
    for (let i = 0; i < 4; i++) {
      await act(async () => window.dispatchEvent(new Event("focus")));
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    expect(describeCalls).toBe(1);

    // Machine goes down while unfocused: focus wakes must not re-probe it before its 5 min cadence.
    nextResult = async () => {
      throw new Error("SSH connection failed (exit 255, host unreachable)");
    };
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(describeCalls).toBe(2);
    expect(latestOnline).toBe(false);

    for (let i = 0; i < 5; i++) {
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      await act(async () => window.dispatchEvent(new Event("focus")));
    }
    expect(describeCalls).toBe(2);

    // When a fresh reconnect describe succeeds right before notifyRemoteRecovered, the watcher
    // reuses that brand-new descriptor instead of issuing a duplicate environment.describe.
    nextResult = async () => ({
      environmentId: machine.environmentId,
      name: machine.name,
      capabilities: ["machine.changes"],
      providers: ["codex"],
    });
    await act(async () => {
      await remoteRequest(machine.id, "environment.describe", {}, true);
      notifyRemoteRecovered(machine.environmentId);
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(describeCalls).toBe(3);
    expect(latestOnline).toBe(true);
  } finally {
    act(() => root.unmount());
    adoptRemoteMachineInventory([]);
    resetRemoteHealth();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
