import { beforeEach, describe, expect, it, vi } from "vitest";
import { remoteRequest } from "../../connections/public/connections";
import { machineCapabilities, machineProjects } from "../../automations/model/machineSnapshot";
import { LOCAL_SYNC_MACHINE_NAME } from "../../connections/model/localSync";
import type { RemoteMachine } from "../../connections/model/protocol";
import {
  boardEpicsFromHost,
  approveEpic,
  cancelEpic,
  replanEpic,
  updateEpic,
  recheckEpicFinalReview,
  type BoardEpic,
} from "./epicClient";
import type { HostEpic } from "./hostEpics";

// Mock the entry the client imports: the model module sits in an import cycle, so spreading
// its original can hand the client the real transport before the mock exists.
vi.mock("../../connections/public/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/connections")>()),
  remoteRequest: vi.fn(),
}));
vi.mock("../../automations/model/machineSnapshot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../automations/model/machineSnapshot")>()),
  machineProjects: vi.fn(),
  machineCapabilities: vi.fn(),
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(machineProjects).mockResolvedValue([]);
  vi.mocked(machineCapabilities).mockResolvedValue([
    "tasks.continue-until-done",
    "epics.direct-checkout",
    "epics.final-review",
    "tasks.run-budget",
    "tasks.preflight",
    "tasks.evaluation",
  ]);
});

const mac: RemoteMachine = {
  id: "machine-mac",
  name: "MacBook",
  endpoint: "http://127.0.0.1:41000",
  environmentId: "env-mac",
  ssh: { target: "me@macbook", remotePort: 3774 },
};
const local: RemoteMachine = {
  id: "machine-local",
  name: LOCAL_SYNC_MACHINE_NAME,
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
};

const stored: HostEpic = {
  id: "launch",
  title: "Launch the beta",
  prompt: "Ship the beta",
  projectIds: ["p-app", "p-gone", "p-api"],
  leadProjectId: "p-app",
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
  runtimeMode: "auto",
  maxRunMinutes: 0,
  verifyDefaults: { review: true },
  approvePlan: false,
  status: "planning",
  taskIds: [],
  createdAt: 1,
  updatedAt: 1,
};

describe("epic client", () => {
  it("rechecks final acceptance against the exact epic revision", async () => {
    const [epic] = boardEpicsFromHost(
      local,
      [{ id: "p-app", cwd: "G:/app", name: "app" }],
      [{ ...stored, status: "blocked", finalReview: true }],
    );
    vi.mocked(remoteRequest).mockResolvedValue({
      ...stored,
      status: "running",
      finalReview: true,
      updatedAt: 3,
    });
    expect(await recheckEpicFinalReview(epic)).toMatchObject({ status: "running", updatedAt: 3 });
    expect(remoteRequest).toHaveBeenCalledWith(
      local.id,
      "epics.final-review.recheck",
      { epicId: epic.id, expectedUpdatedAt: epic.updatedAt },
      false,
      true,
    );
  });
  it("shows a host epic on its machine, with the projects it still has", () => {
    const [epic] = boardEpicsFromHost(
      mac,
      [
        { id: "p-api", cwd: "/Users/me/api", name: "api" },
        { id: "p-app", cwd: "/Users/me/app", name: "app" },
      ],
      [stored],
    );
    expect(epic).toMatchObject({
      machineId: "machine-mac",
      machineName: "MacBook",
    });
    expect(epic.projects).toEqual([
      { id: "p-app", cwd: "remote://env-mac/Users/me/app", name: "app" },
      { id: "p-api", cwd: "remote://env-mac/Users/me/api", name: "api" },
    ]);
    expect(
      boardEpicsFromHost(local, [{ id: "p-app", cwd: "G:/app", name: "app" }], [stored])[0],
    ).toMatchObject({
      machineName: "this computer",
      projects: [{ cwd: "G:/app" }],
    });
  });
});

describe("confirmed epic mutation results", () => {
  it.each([
    {
      method: "epics.update",
      status: "running",
      invoke: (epic: BoardEpic) =>
        updateEpic(epic, {
          autoMerge: true,
          continueUntilDone: true,
          maxRunningTasks: 2,
          maxRunMinutes: 0,
        }),
      params: {
        settings: {
          autoMerge: true,
          continueUntilDone: true,
          maxRunningTasks: 2,
          maxRunMinutes: 0,
        },
        expectedUpdatedAt: stored.updatedAt,
      },
    },
    { method: "epics.approve", status: "running", invoke: approveEpic, params: {} },
    {
      method: "epics.replan",
      status: "planning",
      invoke: (epic: BoardEpic) => replanEpic(epic, "  Narrow scope  "),
      params: { feedback: "Narrow scope" },
    },
    { method: "epics.cancel", status: "cancelled", invoke: cancelEpic, params: {} },
  ] as const)(
    "returns the confirmed $method result and clears obsolete host fields",
    async ({ method, status, invoke, params }) => {
      const [current] = boardEpicsFromHost(
        local,
        [{ id: "p-app", cwd: "G:/app", name: "app" }],
        [stored],
      );
      const old = {
        ...current,
        stale: true,
        planError: "Old planner error",
        error: "Old task error",
        plan: { tasks: [] },
        plannerRecoveryPending: true,
      };
      vi.mocked(remoteRequest).mockResolvedValue({ ...stored, status, updatedAt: 20 });
      const updated = await invoke(old);
      expect(updated).toMatchObject({
        id: stored.id,
        status,
        updatedAt: 20,
        machineId: local.id,
        machineName: "this computer",
        projects: current.projects,
      });
      expect(updated.stale).toBeUndefined();
      expect(updated).not.toHaveProperty("planError");
      expect(updated).not.toHaveProperty("error");
      expect(updated).not.toHaveProperty("plan");
      expect(updated).not.toHaveProperty("plannerRecoveryPending");
      expect(remoteRequest).toHaveBeenCalledWith(
        local.id,
        method,
        { epicId: stored.id, ...params },
        false,
        true,
      );
      expect(remoteRequest).toHaveBeenCalledOnce();
      expect(machineProjects).not.toHaveBeenCalled();
      expect(old.stale).toBe(true);
    },
  );

  it("sends the reviewed version with an approval or replan when the Host guards it", async () => {
    const [current] = boardEpicsFromHost(local, [], [stored]);
    const guarded = { ...current, decisionGuardSupported: true };
    vi.mocked(remoteRequest).mockResolvedValue(stored);
    await approveEpic(guarded);
    await replanEpic(guarded, "");
    expect(vi.mocked(remoteRequest).mock.calls.map((call) => [call[1], call[2]])).toEqual([
      ["epics.approve", { epicId: stored.id, expectedUpdatedAt: stored.updatedAt }],
      ["epics.replan", { epicId: stored.id, expectedUpdatedAt: stored.updatedAt }],
    ]);
  });

  it("propagates mutation failures without fabricating an updated epic", async () => {
    const [current] = boardEpicsFromHost(mac, [], [stored]);
    vi.mocked(remoteRequest).mockRejectedValue(new Error("Host unavailable"));
    await expect(cancelEpic(current)).rejects.toThrow("Host unavailable");
    expect(current.status).toBe("planning");
  });
});
