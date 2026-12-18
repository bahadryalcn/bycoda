import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../connections/model/protocol";

const { request, invokeMock } = vi.hoisted(() => ({
  request: vi.fn(),
  invokeMock: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: invokeMock,
}));
vi.mock("../../connections/model/connections", async (original) => ({
  ...(await original<typeof import("../../connections/model/connections")>()),
  remoteRequest: request,
  recordRemoteCapabilities: vi.fn(),
}));

import {
  deleteHostAutomation,
  invalidateHostAutomationReads,
  listHostAutomations,
  probeMachines,
} from "./hostAutomationClient";
import {
  MACHINE_SNAPSHOT_TTL_MS,
  invalidateMachineSnapshot,
  machineCapabilities,
  machineProjects,
} from "./machineSnapshot";
import {
  applyRemoteConnection,
  notifyRemoteRecovered,
  resetRemoteHealth,
} from "../../connections/model/remoteHealth";
import { deleteEpic, epicMachines, listBoardEpics } from "../../tasks/model/epicClient";
import { listBoardTasks, probeTaskMachines } from "../../tasks/model/taskClient";

const mac: RemoteMachine = {
  id: "machine-mac",
  name: "MacBook",
  endpoint: "http://127.0.0.1:41000",
  environmentId: "env-mac",
  ssh: { target: "me@macbook", remotePort: 3774 },
};
const mini: RemoteMachine = { ...mac, id: "machine-mini", name: "Mini", environmentId: "env-mini" };

function calls(method: string, machineId?: string) {
  return request.mock.calls.filter(
    ([id, name]) => name === method && (!machineId || id === machineId),
  ).length;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-04T10:00:00Z"));
  resetRemoteHealth();
  invalidateMachineSnapshot();
  request.mockReset();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue([mac, mini]);
  request.mockImplementation(async (_id: string, method: string) => {
    if (method === "environment.describe")
      return {
        capabilities: ["tasks", "epics", "tasks.todo", "automations"],
      };
    if (method === "projects.list") return [];
    return [];
  });
});
afterEach(() => {
  resetRemoteHealth();
  vi.useRealTimers();
});

describe("machine snapshot", () => {
  it("evicts stalled discovery and ignores its late cache write", async () => {
    let release!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = machineCapabilities(mac);
    const failure = expect(pending).rejects.toThrow("Machine discovery timed out");
    await vi.advanceTimersByTimeAsync(20_001);
    await failure;
    expect(await machineCapabilities(mac)).toContain("tasks");
    release({ capabilities: ["obsolete"] });
    await Promise.resolve();
    expect(await machineCapabilities(mac)).toContain("tasks");
  });
  it("shares Tasks and Epics metadata, then binds fresh automation reads to the original Host", async () => {
    // What TasksView does: three probes, then the task and epic lists.
    const [reach, epicHosts] = await Promise.all([
      probeTaskMachines(),
      epicMachines(),
      probeMachines(),
    ]);
    await Promise.all([listBoardTasks(reach.capable), listBoardEpics(epicHosts)]);
    for (const machine of [mac, mini]) {
      expect(calls("environment.describe", machine.id)).toBe(1);
      expect(calls("projects.list", machine.id)).toBe(1);
    }
    // Automation reveal needs a fresh, paired project/list read on the captured
    // environment; the shared Tasks/Epics cache cannot certify this source.
    await listHostAutomations(reach.capable);
    for (const machine of [mac, mini]) {
      expect(calls("environment.describe", machine.id)).toBe(1);
      expect(calls("projects.list", machine.id)).toBe(2);
      expect(request).toHaveBeenCalledWith(
        machine.id,
        "projects.list",
        {},
        false,
        false,
        machine.environmentId,
      );
      expect(request).toHaveBeenCalledWith(
        machine.id,
        "automations.list",
        {},
        false,
        false,
        machine.environmentId,
      );
    }
  });

  it("shares epic and automation lists between a board and the background notifier", async () => {
    invalidateHostAutomationReads(mac.id);
    await Promise.all([
      listBoardEpics([mac]),
      listBoardEpics([mac]),
      listHostAutomations([mac]),
      listHostAutomations([mac], { maxAgeMs: 35_000 }),
    ]);
    expect(calls("epics.list", mac.id)).toBe(1);
    expect(calls("automations.list", mac.id)).toBe(1);
    // The notifier tolerates recent data; a view always reads fresh.
    await listHostAutomations([mac], { maxAgeMs: 35_000 });
    expect(calls("automations.list", mac.id)).toBe(1);
    await listHostAutomations([mac]);
    expect(calls("automations.list", mac.id)).toBe(2);
    vi.advanceTimersByTime(35_001);
    await listHostAutomations([mac], { maxAgeMs: 35_000 });
    expect(calls("automations.list", mac.id)).toBe(3);
  });

  it("reads epics and automations again after this desktop wrote to the machine", async () => {
    invalidateHostAutomationReads(mac.id);
    await listHostAutomations([mac], { maxAgeMs: 35_000 });
    await deleteHostAutomation({ id: "auto", host: { machineId: mac.id } } as never);
    await listHostAutomations([mac], { maxAgeMs: 35_000 });
    expect(calls("automations.list", mac.id)).toBe(2);
    let release!: (value: unknown[]) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const before = listBoardEpics([mac]);
    await vi.advanceTimersByTimeAsync(0);
    await deleteEpic({ id: "goal", machineId: mac.id } as never);
    const after = listBoardEpics([mac]);
    release([]);
    await Promise.all([before, after]);
    expect(calls("epics.list", mac.id)).toBe(2);
  });

  it("reuses the answers until the TTL passes, then asks again", async () => {
    await probeMachines();
    await probeMachines();
    expect(calls("environment.describe")).toBe(2);
    vi.advanceTimersByTime(MACHINE_SNAPSHOT_TTL_MS + 1);
    await probeMachines();
    expect(calls("environment.describe")).toBe(4);
  });

  it("asks again after the snapshot is invalidated for a machine", async () => {
    await probeMachines();
    invalidateMachineSnapshot(mac.id);
    await probeMachines();
    expect(calls("environment.describe", mac.id)).toBe(2);
    expect(calls("environment.describe", mini.id)).toBe(1);
  });

  it("does not keep a failed describe", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    invokeMock.mockResolvedValue([mac]);
    expect((await probeMachines()).unreachable).toEqual(["MacBook"]);
    expect((await probeMachines()).capable).toEqual([mac]);
  });
});

it("forces a retry through the tunnel failure cache while sharing parallel probes", async () => {
  await probeMachines();
  request.mockClear();
  await Promise.all([probeMachines("tasks", true), probeMachines("epics", true)]);
  expect(calls("environment.describe")).toBe(2);
  expect(request).toHaveBeenCalledWith(mac.id, "environment.describe", {}, true);
});

it("retains the actual discovery failure for each unreachable host", async () => {
  request.mockRejectedValue(new Error("Host identity changed"));
  const reach = await probeMachines();
  expect(reach.unreachableErrors).toEqual({
    [mac.id]: "Host identity changed",
    [mini.id]: "Host identity changed",
  });
});

it("pauses background environment.describe and projects.list polls while SSH tunnel is closed, allows fresh retries, and resumes on recovery", async () => {
  applyRemoteConnection(mac.environmentId, {
    type: "tunnel-exit",
    exitCode: 255,
    stderr: "probe failed",
    at: Date.now(),
  });

  // Repeated background probes (e.g. 60s notification ticks) skip the suspended SSH remote
  // without sending environment.describe, while still probing healthy machines.
  const first = await probeMachines();
  expect(calls("environment.describe", mac.id)).toBe(0);
  expect(calls("environment.describe", mini.id)).toBe(1);
  expect(first.capable).toEqual([mini]);
  expect(first.unreachableMachines).toEqual([mac]);

  vi.advanceTimersByTime(60_000);
  await probeMachines();
  await expect(machineProjects(mac)).rejects.toThrow(/unreachable|SSH/i);
  expect(calls("environment.describe", mac.id)).toBe(0);
  expect(calls("projects.list", mac.id)).toBe(0);

  // Explicit user retry (fresh = true) still dials the machine.
  const retried = await probeMachines("tasks", true);
  expect(calls("environment.describe", mac.id)).toBe(1);
  expect(request).toHaveBeenCalledWith(mac.id, "environment.describe", {}, true);
  expect(retried.capable).toEqual([mac, mini]);

  // After recovery, background polling resumes automatically.
  request.mockClear();
  notifyRemoteRecovered(mac.environmentId);
  const resumed = await probeMachines();
  expect(calls("environment.describe", mac.id)).toBe(1);
  expect(resumed.capable).toEqual([mac, mini]);
});
