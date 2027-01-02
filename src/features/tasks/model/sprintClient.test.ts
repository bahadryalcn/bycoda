// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  planningCoordinator,
  planningTaskRef,
  SPRINT_POLL_MS,
  useSprintBoard,
  type SprintBoardController,
} from "./sprintClient";
import {
  HOST_SPRINTS,
  HOST_TASK_HISTORY,
  sprintTaskKey,
  type HostSprint,
  type SprintFields,
  type SprintProjectRef,
} from "./hostSprints";
import { notifyRemoteRecovered } from "../../connections/model/remoteHealth";
import type { RemoteMachine } from "../../connections/model/protocol";
import type { BoardTask } from "./taskClient";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";

const mocks = vi.hoisted(() => ({ request: vi.fn(), capabilities: vi.fn() }));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: mocks.request }));
vi.mock("../../automations/model/machineSnapshot", () => ({
  machineCapabilities: mocks.capabilities,
}));

const local: RemoteMachine = {
  id: "local",
  name: "This computer",
  localHost: true,
  endpoint: "http://127.0.0.1:3774",
  environmentId: "windows",
};
const remote: RemoteMachine = {
  id: "remote",
  name: "MacBook",
  endpoint: "http://mac:3774",
  environmentId: "mac",
};
let root: Root | undefined;
let container: HTMLDivElement;
let board: SprintBoardController;
function Harness({
  machines = [local, remote],
  projects = [],
  tasks = [],
  onRead,
}: {
  machines?: RemoteMachine[];
  projects?: SprintProjectRef[];
  tasks?: BoardTask[];
  onRead?: Parameters<typeof useSprintBoard>[3];
}) {
  const current = useSprintBoard(machines, tasks, projects, onRead);
  useEffect(() => {
    board = current;
  });
  return null;
}
beforeEach(() => {
  resetRetainedState();
  focusManager.setFocused(true);
  mocks.capabilities.mockReset().mockResolvedValue([HOST_SPRINTS]);
  mocks.request.mockReset().mockImplementation(async (_id, method) => {
    if (method === "sprints.list") return { sprints: [], planning: [], sources: [] };
    throw new Error(`Unexpected ${method}`);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
  focusManager.setFocused(undefined);
});

describe("sprint planning authority", () => {
  it("publishes confirmed coordinator reads for the shared catalog", async () => {
    const onRead = vi.fn();
    await act(async () => root!.render(createElement(Harness, { onRead })));
    expect(onRead).toHaveBeenCalledWith(local, { sprints: [], planning: [], sources: [] });
  });
  it("replaces a pruned source cursor with a scoped snapshot and marks the gap", async () => {
    const project = { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" };
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [{ environmentId: "mac", cursor: 2, syncedAt: 1, visibleProjectIds: ["b"] }],
        };
      if (method === "tasks.events")
        return { gap: true, cursor: 2, events: [], hasMore: false, historyAvailableFrom: 50 };
      if (method === "tasks.snapshotWithCursor")
        return {
          cursor: 20,
          historyAvailableFrom: 50,
          tasks: [
            { id: "included", projectId: "b", title: "Included", status: "todo", updatedAt: 40 },
            {
              id: "excluded",
              projectId: "other",
              title: "Excluded",
              status: "todo",
              updatedAt: 40,
            },
          ],
        };
      if (method === "sprints.ingest") return {};
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects: [project] })));
    await act(async () => board.refresh());
    const call = mocks.request.mock.calls.find((entry) => entry[1] === "sprints.ingest");
    expect(call?.[2]).toMatchObject({
      input: {
        environmentId: "mac",
        fromCursor: 2,
        historyGap: true,
        cursor: 20,
        snapshot: { historyAvailableFrom: 50, tasks: [{ id: "included" }] },
      },
    });
  });
  it("keeps coordinator loading visible until both read lanes settle", async () => {
    const replies: ((value: unknown) => void)[] = [];
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return new Promise((resolve) => {
          replies.push(resolve);
        });
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, {})));
    let readback!: Promise<void>;
    await act(async () => {
      readback = board.refresh(false);
    });
    expect(replies).toHaveLength(2);
    expect(board.loading).toBe(true);
    expect(board.initialLoading).toBe(true);
    await act(async () => {
      replies[1]({ sprints: [], planning: [], sources: [] });
      await readback;
    });
    expect(board.loading).toBe(true);
    expect(board.initialLoading).toBe(false);
    const sync = board.refresh();
    await act(async () => {
      replies[0]({ sprints: [], planning: [], sources: [] });
    });
    // Catch-up's final coordinator read also owns a loading token.
    expect(replies).toHaveLength(3);
    expect(board.loading).toBe(true);
    await act(async () => {
      replies[2]({ sprints: [], planning: [], sources: [] });
      await sync;
    });
    expect(board.loading).toBe(false);
  });
  it("publishes coordinator data and coalesces catch-up while a source is slow", async () => {
    const project = { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" };
    const sprint = { id: "sprint", name: "Available now", projects: [project] } as HostSprint;
    let resolveEvents!: (value: unknown) => void;
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [sprint],
          planning: [],
          sources: [
            { environmentId: "mac", cursor: 0, syncedAt: Date.now(), visibleProjectIds: ["b"] },
          ],
        };
      if (method === "tasks.events")
        return new Promise((resolve) => {
          resolveEvents = resolve;
        });
      if (method === "sprints.ingest") return {};
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects: [project] })));
    expect(board.sprints).toEqual([sprint]);
    expect(board.loading).toBe(false);
    let refresh!: Promise<void>;
    const concurrent: Promise<void>[] = [];
    await act(async () => {
      refresh = board.refresh();
      for (let tick = 0; tick < 20; tick++) concurrent.push(board.refresh());
    });
    expect(mocks.request.mock.calls.filter((call) => call[1] === "tasks.events")).toHaveLength(1);
    await act(async () => {
      resolveEvents({ cursor: 0, events: [], hasMore: false });
      await Promise.all([refresh, ...concurrent]);
    });
    expect(mocks.request.mock.calls.filter((call) => call[1] === "tasks.events")).toHaveLength(1);
    expect(mocks.request.mock.calls.filter((call) => call[1] === "sprints.list")).toHaveLength(2);
  });
  it("reads an acknowledged create back without waiting for source history, but lifecycle still waits", async () => {
    const project = { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" };
    const sprint = { id: "sprint", name: "New", projects: [project], revision: 1 } as HostSprint;
    let failEvents!: (reason: Error) => void;
    let created = false;
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: created ? [sprint] : [],
          planning: [],
          sources: [
            { environmentId: "mac", cursor: 0, syncedAt: Date.now(), visibleProjectIds: ["b"] },
          ],
        };
      if (method === "tasks.events")
        return new Promise((_resolve, reject) => {
          failEvents = reject;
        });
      if (method === "sprints.create") {
        created = true;
        return sprint;
      }
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects: [project] })));
    await act(async () => {
      await board.create({
        name: "New",
        projects: [project],
        capacityPoints: null,
        projectCapacities: {},
      });
    });
    expect(board.sprints).toEqual([sprint]);
    let result!: Promise<unknown>;
    await act(async () => {
      result = board.command(sprint, "start").catch((error) => error);
    });
    expect(mocks.request.mock.calls.some((call) => call[1] === "sprints.start")).toBe(false);
    await act(async () => {
      failEvents(new Error("Offline"));
      expect(await result).toEqual(
        expect.objectContaining({ message: expect.stringContaining("Synchronize") }),
      );
    });
    expect(mocks.request.mock.calls.some((call) => call[1] === "sprints.start")).toBe(false);
  });
  it("retires an in-flight source when the visible project scope changes", async () => {
    const project = { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" };
    let resolveEvents!: (value: unknown) => void;
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [
            { environmentId: "mac", cursor: 0, syncedAt: Date.now(), visibleProjectIds: ["b"] },
          ],
        };
      if (method === "tasks.events")
        return new Promise((resolve) => {
          resolveEvents = resolve;
        });
      if (method === "sprints.ingest") return {};
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects: [project] })));
    const oldRead = board.refresh();
    await act(async () => root!.render(createElement(Harness, { projects: [] })));
    await act(async () => {
      resolveEvents({ cursor: 0, events: [], hasMore: false });
      await oldRead;
    });
    expect(mocks.request.mock.calls.some((call) => call[1] === "sprints.ingest")).toBe(false);
    expect(board.syncErrors).toEqual([]);
  });
  it("follows a pre-mutation coordinator read with one fresh readback", async () => {
    await act(async () => root!.render(createElement(Harness, {})));
    let resolveOld!: (value: unknown) => void;
    const saved = { id: "new", name: "New", projects: [] } as unknown as HostSprint;
    let reads = 0;
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list") {
        if (++reads === 1)
          return new Promise((resolve) => {
            resolveOld = resolve;
          });
        return { sprints: [saved], planning: [], sources: [] };
      }
      if (method === "sprints.create") return saved;
      throw new Error(`Unexpected ${method}`);
    });
    let old!: Promise<void>;
    let created!: Promise<HostSprint>;
    await act(async () => {
      old = board.refresh(false);
    });
    await act(async () => {
      created = board.create({
        name: "New",
        projects: [],
        capacityPoints: null,
        projectCapacities: {},
      });
    });
    expect(reads).toBe(1);
    await act(async () => {
      resolveOld({ sprints: [], planning: [], sources: [] });
      await Promise.all([old, created]);
    });
    expect(reads).toBe(2);
    expect(board.sprints).toEqual([saved]);
  });
  it("uses stable environment identity and never falls back from a missing chosen Host", () => {
    expect(planningCoordinator([local, remote], "")).toEqual(local);
    expect(planningCoordinator([remote, local], "")).toEqual(local);
    expect(planningCoordinator([remote], "")).toEqual(remote);
    expect(planningCoordinator([local, remote], "missing")).toBeUndefined();
    expect(
      planningTaskRef({ machineId: "remote", projectId: "same-id", id: "task" }, [local, remote]),
    ).toEqual({ environmentId: "mac", projectId: "same-id", taskId: "task" });
    expect(
      planningTaskRef({ machineId: "local", projectId: "same-id", id: "task" }, [local, remote])
        ?.environmentId,
    ).toBe("windows");
  });
  it("defers initial reads while hidden then reads the chosen coordinator", async () => {
    focusManager.setFocused(false);
    await act(async () => root!.render(createElement(Harness, {})));
    expect(mocks.request).not.toHaveBeenCalled();
    await act(async () => focusManager.setFocused(true));
    expect(mocks.request).toHaveBeenCalledWith("local", "sprints.list");
    expect(board.supported).toBe(true);
  });
  it("retains a chosen unavailable authority without creating a second local board", async () => {
    await act(async () => root!.render(createElement(Harness, {})));
    mocks.request.mockClear();
    await act(async () => board.setCoordinatorEnvironmentId("missing"));
    expect(board.coordinator).toBeUndefined();
    expect(board.coordinatorEnvironmentId).toBe("missing");
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("pins the first local authority even if the local machine is replaced", async () => {
    await act(async () => root!.render(createElement(Harness, {})));
    expect(board.coordinatorEnvironmentId).toBe("windows");
    mocks.request.mockClear();
    await act(async () =>
      root!.render(
        createElement(Harness, {
          machines: [{ ...local, id: "replacement", environmentId: "windows-new" }, remote],
        }),
      ),
    );
    expect(board.coordinator).toBeUndefined();
    expect(board.coordinatorEnvironmentId).toBe("windows");
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("reuses create identity after an uncertain acknowledgement", async () => {
    await act(async () => root!.render(createElement(Harness, {})));
    const fields: SprintFields = {
      name: "Sprint A",
      projects: [{ environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" }],
      capacityPoints: null,
      projectCapacities: {},
    };
    mocks.request.mockImplementation(async (_id, method, params) => {
      if (method === "sprints.list") return { sprints: [], planning: [], sources: [] };
      if (method === "sprints.create") {
        if (mocks.request.mock.calls.filter((call) => call[1] === method).length === 1)
          throw new Error("Connection closed");
        return { ...params.input, revision: 1, state: "planned" };
      }
    });
    await expect(board.create(fields)).rejects.toThrow("Connection closed");
    await act(async () => {
      await board.create(fields);
    });
    const writes = mocks.request.mock.calls.filter((call) => call[1] === "sprints.create");
    expect(writes).toHaveLength(2);
    expect(writes[0][2].input.id).toBe(writes[1][2].input.id);
    expect(writes[0][2].input.requestId).toBe(writes[1][2].input.requestId);
  });
  it("replays the persisted source cursor after remount instead of replacing history with a later snapshot", async () => {
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [{ environmentId: "windows", cursor: 5, syncedAt: 1, visibleProjectIds: ["a"] }],
        };
      if (method === "tasks.events")
        return {
          cursor: 6,
          hasMore: false,
          events: [
            {
              sequence: 6,
              projectId: "a",
              taskId: "existing",
              status: "done",
              effectiveAt: 2,
              deleted: false,
            },
          ],
        };
      if (method === "sprints.ingest") return {};
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () =>
      root!.render(
        createElement(Harness, {
          projects: [{ environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" }],
        }),
      ),
    );
    expect(mocks.request.mock.calls.some((call) => call[1] === "tasks.snapshotWithCursor")).toBe(
      false,
    );
    expect(mocks.request).toHaveBeenCalledWith("local", "tasks.events", {
      after: 5,
      limit: 500,
      projectIds: ["a"],
    });
    expect(mocks.request).toHaveBeenCalledWith("local", "sprints.ingest", {
      input: expect.objectContaining({ fromCursor: 5, cursor: 6 }),
    });
    expect(board.syncErrors).toEqual([]);
  });
  it("rejects a source sequence gap before filtering and does not advance the coordinator", async () => {
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [{ environmentId: "windows", cursor: 5, syncedAt: 1, visibleProjectIds: ["a"] }],
        };
      if (method === "tasks.events")
        return {
          cursor: 7,
          hasMore: false,
          events: [
            {
              sequence: 7,
              projectId: "hidden",
              taskId: "missing",
              status: "done",
              effectiveAt: 2,
              deleted: false,
            },
          ],
        };
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () =>
      root!.render(
        createElement(Harness, {
          projects: [{ environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" }],
        }),
      ),
    );
    expect(mocks.request.mock.calls.some((call) => call[1] === "sprints.ingest")).toBe(false);
    expect(board.syncErrors.join()).toContain("history has a gap");
  });
  it("does not publish an old authority's in-flight planning mutation into the replacement board", async () => {
    const task = { id: "task", projectId: "a", machineId: "local", title: "Task" } as BoardTask;
    const projects = [{ environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" }];
    let resolvePlan: (value: unknown) => void = () => {};
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list") return { sprints: [], planning: [], sources: [] };
      if (method === "tasks.snapshotWithCursor")
        return {
          tasks: [{ id: "task", projectId: "a", title: "Task", status: "todo", updatedAt: 1 }],
          cursor: 1,
        };
      if (method === "tasks.events") return { cursor: 1, hasMore: false, events: [] };
      if (method === "sprints.ingest") return {};
      if (method === "sprints.plan")
        return new Promise((resolve) => {
          resolvePlan = resolve;
        });
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects, tasks: [task] })));
    let operation: ReturnType<SprintBoardController["plan"]>;
    await act(async () => {
      operation = board.plan(task, "sprint", 3);
    });
    await act(async () => board.setCoordinatorEnvironmentId("mac"));
    await act(async () => {
      resolvePlan({
        environmentId: "windows",
        projectId: "a",
        taskId: "task",
        sprintId: "sprint",
        storyPoints: 3,
        revision: 1,
      });
      await operation!;
    });
    expect(board.coordinatorEnvironmentId).toBe("mac");
    expect(board.planning.size).toBe(0);
  });
  it("synchronizes a known task's machine before planning when its source is about to expire", async () => {
    const task = { id: "task", projectId: "a", machineId: "local", title: "Task" } as BoardTask;
    const projects = [{ environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" }];
    let lists = 0;
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          // After the first snapshot the coordinator last heard from this machine 50 s ago.
          sources:
            ++lists > 1
              ? [
                  {
                    environmentId: "windows",
                    cursor: 1,
                    syncedAt: Date.now() - 50_000,
                    visibleProjectIds: ["a"],
                  },
                ]
              : [],
        };
      if (method === "tasks.snapshotWithCursor")
        return {
          tasks: [{ id: "task", projectId: "a", title: "Task", status: "todo", updatedAt: 1 }],
          cursor: 1,
        };
      if (method === "tasks.events") return { cursor: 1, hasMore: false, events: [] };
      if (method === "sprints.ingest") return {};
      if (method === "sprints.plan")
        return { ...projects[0], taskId: "task", sprintId: "sprint", storyPoints: 3, revision: 1 };
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects, tasks: [task] })));
    const start = mocks.request.mock.calls.length;
    await act(async () => {
      await board.plan(task, "sprint", 3);
    });
    const methods = mocks.request.mock.calls.slice(start).map((call) => call[1]);
    expect(methods.indexOf("sprints.ingest")).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf("sprints.ingest")).toBeLessThan(methods.indexOf("sprints.plan"));
  });
  it("marks a bounded catch-up incomplete and asks for another refresh", async () => {
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method, params) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [{ environmentId: "windows", cursor: 5, syncedAt: 1, visibleProjectIds: ["a"] }],
        };
      if (method === "tasks.events")
        return {
          cursor: params.after + 1,
          hasMore: true,
          events: [
            {
              sequence: params.after + 1,
              projectId: "a",
              taskId: "existing",
              status: "done",
              effectiveAt: 2,
              deleted: false,
            },
          ],
        };
      if (method === "sprints.ingest") return {};
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () =>
      root!.render(
        createElement(Harness, {
          projects: [{ environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" }],
        }),
      ),
    );
    const ingests = mocks.request.mock.calls.filter((call) => call[1] === "sprints.ingest");
    expect(ingests).toHaveLength(10);
    expect(ingests.at(-1)?.[2].input).toMatchObject({ cursor: 15, caughtUp: false });
    expect(board.syncErrors.join()).toContain("More task history remains");
  });
  describe("polling lifecycle", () => {
    const calls = (method: string, id?: string) =>
      mocks.request.mock.calls.filter(
        (call) => call[1] === method && (id === undefined || call[0] === id),
      ).length;
    afterEach(() => vi.useRealTimers());

    it("backs off while the coordinator fails, keeps the last board, and a requested refresh restores the cadence", async () => {
      vi.useFakeTimers();
      const sprint = { id: "kept", name: "Kept", projects: [] } as unknown as HostSprint;
      let offline = false;
      mocks.request.mockImplementation(async (_id, method) => {
        if (method === "sprints.list") {
          if (offline) throw new Error("Host offline");
          return { sprints: [sprint], planning: [], sources: [] };
        }
        throw new Error(`Unexpected ${method}`);
      });
      await act(async () => root!.render(createElement(Harness, {})));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(board.sprints).toEqual([sprint]);
      offline = true;
      // Healthy polls run every interval; the first failure doubles the wait.
      await act(async () => vi.advanceTimersByTimeAsync(SPRINT_POLL_MS));
      const failed = calls("sprints.list");
      expect(board.error).toBe("Host offline");
      expect(board.sprints).toEqual([sprint]);
      await act(async () => vi.advanceTimersByTimeAsync(SPRINT_POLL_MS * 2));
      expect(calls("sprints.list")).toBe(failed + 1);
      // Two failures: the next attempt waits four intervals, not one.
      await act(async () => vi.advanceTimersByTimeAsync(SPRINT_POLL_MS * 3));
      expect(calls("sprints.list")).toBe(failed + 1);
      offline = false;
      await act(async () => board.refresh());
      const restored = calls("sprints.list");
      await act(async () => vi.advanceTimersByTimeAsync(SPRINT_POLL_MS));
      expect(calls("sprints.list")).toBeGreaterThan(restored);
      expect(board.error).toBeNull();
    });
    it("backs off only the failing source machine and retries it on a requested refresh", async () => {
      vi.useFakeTimers();
      const projects: SprintProjectRef[] = [
        { environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" },
        { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" },
      ];
      mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
      mocks.request.mockImplementation(async (id, method) => {
        if (method === "sprints.list")
          return {
            sprints: [],
            planning: [],
            sources: [
              {
                environmentId: "windows",
                cursor: 5,
                syncedAt: Date.now(),
                visibleProjectIds: ["a"],
              },
              { environmentId: "mac", cursor: 3, syncedAt: Date.now(), visibleProjectIds: ["b"] },
            ],
          };
        if (method === "tasks.events") {
          if (id === "remote") throw new Error("Offline");
          return { cursor: 5, hasMore: false, events: [] };
        }
        // The healthy source commits its caught-up cursor; without this it would fail and back off too.
        if (method === "sprints.ingest") return {};
        throw new Error(`Unexpected ${method}`);
      });
      await act(async () => root!.render(createElement(Harness, { projects })));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(calls("tasks.events", "remote")).toBe(1);
      const healthy = calls("tasks.events", "local");
      // The offline machine waits out its backoff while the healthy one keeps polling.
      await act(async () => vi.advanceTimersByTimeAsync(SPRINT_POLL_MS));
      expect(calls("tasks.events", "local")).toBe(healthy + 1);
      expect(calls("tasks.events", "remote")).toBe(1);
      expect(board.syncFailures.mac).toContain("Offline");
      await act(async () => board.refresh());
      expect(calls("tasks.events", "remote")).toBe(2);
    });
    it("does not poll while hidden and reads again when shown", async () => {
      vi.useFakeTimers();
      await act(async () => root!.render(createElement(Harness, {})));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      const before = calls("sprints.list");
      await act(async () => focusManager.setFocused(false));
      await act(async () => vi.advanceTimersByTimeAsync(SPRINT_POLL_MS * 4));
      expect(calls("sprints.list")).toBe(before);
      await act(async () => focusManager.setFocused(true));
      expect(calls("sprints.list")).toBeGreaterThan(before);
    });
  });
  it("does not block an online sprint because an unrelated project's machine is offline", async () => {
    const projects: SprintProjectRef[] = [
      { environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" },
      { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" },
    ];
    const sprint: HostSprint = {
      id: "only-a",
      name: "Only A",
      projects: [projects[0]],
      capacityPoints: null,
      projectCapacities: {},
      state: "planned",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [sprint],
          planning: [],
          sources: [
            { environmentId: "windows", cursor: 5, syncedAt: Date.now(), visibleProjectIds: ["a"] },
            { environmentId: "mac", cursor: 3, syncedAt: Date.now(), visibleProjectIds: ["b"] },
          ],
        };
      if (method === "tasks.events") {
        if (id === "remote") throw new Error("Offline");
        return { cursor: 5, hasMore: false, events: [] };
      }
      if (method === "sprints.ingest") return {};
      if (method === "sprints.start") return { ...sprint, state: "active" };
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, { projects })));
    expect(board.syncFailures.mac).toContain("Offline");
    expect(board.lifecycleIssue(sprint)).toBeNull();
    await act(async () => {
      await board.command(sprint, "start");
    });
    expect(
      mocks.request.mock.calls.some((call) => call[0] === "local" && call[1] === "sprints.start"),
    ).toBe(true);
  });
  it("clears intentFailures locally when board.plan succeeds (7-8)", async () => {
    const project = { environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" };
    const task = {
      id: "t1",
      machineId: "local",
      projectId: "a",
      title: "Task 1",
      stale: false,
    } as BoardTask;
    const failure = {
      environmentId: "windows",
      projectId: "a",
      taskId: "t1",
      sprintId: "s-closed",
      reason: "sprint_closed" as const,
    };
    const now = Date.now();
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (_id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [
            { environmentId: "windows", cursor: 1, syncedAt: now, visibleProjectIds: ["a"] },
          ],
          intentFailures: [failure],
        };
      if (method === "tasks.events") return { cursor: 1, events: [], hasMore: false };
      if (method === "sprints.ingest") return {};
      if (method === "sprints.plan")
        return {
          environmentId: "windows",
          projectId: "a",
          taskId: "t1",
          sprintId: null,
          storyPoints: null,
          revision: 1,
        };
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () =>
      root!.render(createElement(Harness, { projects: [project], tasks: [task] })),
    );
    const key = sprintTaskKey({ environmentId: "windows", projectId: "a", taskId: "t1" });
    expect(board.intentFailures.get(key)).toEqual(failure);
    await act(async () => {
      await board.plan(task, null);
    });
    expect(board.intentFailures.has(key)).toBe(false);
  });
  it("awaits capability verification on target coordinator instead of rejecting immediately during Save on switch (7-16)", async () => {
    const project = { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" };
    const saved = {
      id: "created-mac",
      name: "Mac Sprint",
      state: "planned",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      projects: [project],
      capacityPoints: null,
      projectCapacities: {},
    } as HostSprint;
    const macCaps = Promise.withResolvers<string[]>();
    mocks.capabilities.mockImplementation(async (machine: RemoteMachine) =>
      machine.id === "remote" ? macCaps.promise : [HOST_SPRINTS],
    );
    mocks.request.mockImplementation(async (id, method) => {
      if (method === "sprints.list") return { sprints: [], planning: [], sources: [] };
      if (method === "sprints.create") {
        expect(id).toBe("remote");
        return saved;
      }
      throw new Error(`Unexpected ${method}`);
    });
    await act(async () => root!.render(createElement(Harness, {})));
    let createPromise!: Promise<HostSprint>;
    await act(async () => {
      createPromise = board.create(
        { name: "Mac Sprint", projects: [project], capacityPoints: null, projectCapacities: {} },
        "mac",
      );
    });
    await act(async () => {
      macCaps.resolve([HOST_SPRINTS]);
      const result = await createPromise;
      expect(result.id).toBe("created-mac");
    });
    expect(board.coordinatorEnvironmentId).toBe("mac");
  });
  it("rejects starting a Host-narrowed partial sprint (7-1)", async () => {
    const project = { environmentId: "windows", projectId: "a", cwd: "C:/a", name: "A" };
    const partialSprint: HostSprint = {
      id: "partial-1",
      name: "Partial",
      state: "planned",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      projects: [project],
      capacityPoints: null,
      projectCapacities: {},
      partial: true,
    };
    await act(async () => root!.render(createElement(Harness, { projects: [project] })));
    await expect(board.command(partialSprint, "start")).rejects.toThrow(
      "Unlock all sprint projects before changing its lifecycle.",
    );
  });
  it("wakes immediately and clears source backoff when notifyRemoteRecovered fires (2-7)", async () => {
    vi.useFakeTimers();
    const project = { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" };
    let macOnline = false;
    let macEventCalls = 0;
    mocks.capabilities.mockResolvedValue([HOST_SPRINTS, HOST_TASK_HISTORY]);
    mocks.request.mockImplementation(async (id, method) => {
      if (method === "sprints.list")
        return {
          sprints: [],
          planning: [],
          sources: [
            { environmentId: "mac", cursor: 1, syncedAt: Date.now(), visibleProjectIds: ["b"] },
          ],
        };
      if (method === "tasks.events" && id === "remote") {
        macEventCalls++;
        if (!macOnline) throw new Error("Offline");
        return { cursor: 1, events: [], hasMore: false };
      }
      if (method === "sprints.ingest") return {};
      throw new Error(`Unexpected ${method}`);
    });
    try {
      await act(async () => root!.render(createElement(Harness, { projects: [project] })));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(macEventCalls).toBe(1);
      expect(board.syncFailures.mac).toContain("Offline");

      // Source recovers: notifyRemoteRecovered wakes it immediately without waiting for backoff.
      macOnline = true;
      await act(async () => {
        notifyRemoteRecovered("mac");
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(macEventCalls).toBe(2);
      expect(board.syncFailures.mac).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
