import { beforeEach, expect, it, vi } from "vitest";
import { buildTaskStop } from "../../../../src/shared/model/host-contracts/task-stop";
import { remoteRequest } from "../../connections/model/connections";
import { machineCapabilities, machineProjects } from "../../automations/model/machineSnapshot";
import { invoke } from "@tauri-apps/api/core";
import type { RemoteMachine } from "../../connections/model/protocol";
import {
  HOST_TASKS_TODO,
  HOST_TASK_CONTINUATION,
  HOST_TASK_REVIEWER_PROFILE,
  parseHostTask,
} from "./hostTasks";
import {
  draftFromTask,
  moveTask,
  newTaskDraft,
  saveTask,
  preflightTaskDraft,
  recordTaskEvaluation,
  reorderTasks,
  type BoardTask,
} from "./taskClient";
import { taskClientErrors } from "./taskClientErrors";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: vi.fn() }));
vi.mock("../../connections/model/remoteMachineChannel", () => ({
  subscribeRemoteMachineChannel: vi.fn(),
}));
vi.mock("../../automations/model/machineSnapshot", () => ({
  machineCapabilities: vi.fn(),
  machineProjects: vi.fn(),
  invalidateMachineSnapshot: vi.fn(),
}));

const local: RemoteMachine = {
  id: "local",
  environmentId: "local-env",
  name: "My PC",
  endpoint: "http://127.0.0.1:3776",
  localHost: true,
};
const remote: RemoteMachine = {
  id: "slow-remote",
  environmentId: "remote-env",
  name: "Offline server",
  endpoint: "ssh://server",
  ssh: { target: "me@server", remotePort: 3776 },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(machineProjects).mockResolvedValue([{ id: "p", cwd: "G:/app", name: "app" }]);
  // Any unrelated-host probe would stay pending and prevent the local save.
  vi.mocked(invoke).mockReturnValue(new Promise(() => {}));
});

it("recovers the same creation after a persisted save loses its reply, including a copied form draft", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION]);
  let persisted: any;
  vi.mocked(remoteRequest).mockImplementation(async (_id, method, params) => {
    if (method === "tasks.list") return [persisted];
    persisted = { ...(params as { task: object }).task, createdAt: 1, updatedAt: 1 };
    throw new Error("Reply lost");
  });
  const draft = { ...newTaskDraft("G:/app", "codex", "codex:test"), title: "Once" };
  await expect(saveTask([local], draft)).rejects.toThrow("Reply lost");
  const saved = await saveTask([local], { ...draft, title: "Still recovering" });
  expect(saved.id).toBe(draft.creation!.id);
  expect(saved.title).toBe("Once");
  expect(draft.id).toBeUndefined();
  expect(
    vi.mocked(remoteRequest).mock.calls.filter(([, method]) => method === "tasks.save"),
  ).toHaveLength(1);
});

it("does not resend when reconciliation is unavailable", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION]);
  vi.mocked(remoteRequest).mockRejectedValue(new Error("Offline"));
  const draft = { ...newTaskDraft("G:/app", "codex", "codex:test"), title: "Once" };
  await expect(saveTask([local], draft)).rejects.toThrow("Offline");
  await expect(saveTask([local], draft)).rejects.toThrow("Offline");
  expect(vi.mocked(remoteRequest).mock.calls.map(([, method]) => method)).toEqual([
    "tasks.save",
    "tasks.list",
  ]);
});

it("reuses creation identity after a read confirms the first save did not persist", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION]);
  let firstId: string | undefined;
  vi.mocked(remoteRequest).mockImplementation(async (_id, method, params) => {
    if (method === "tasks.list") return [];
    const task = (params as { task: { id: string } }).task;
    if (!firstId) {
      firstId = task.id;
      throw new Error("Not delivered");
    }
    return { ...task, createdAt: 1, updatedAt: 1 };
  });
  const draft = { ...newTaskDraft("G:/app", "codex", "codex:test"), title: "Once" };
  await expect(saveTask([local], draft)).rejects.toThrow("Not delivered");
  expect((await saveTask([local], draft)).id).toBe(firstId);
});

it("returns a successful save receipt without requesting capabilities after persistence", async () => {
  let persisted = false;
  vi.mocked(machineCapabilities).mockImplementation(async () => {
    if (persisted) throw new Error("Descriptor unavailable");
    return [HOST_TASK_CONTINUATION, "tasks.workspaces"];
  });
  vi.mocked(remoteRequest).mockImplementation(async (_id, _method, params) => {
    persisted = true;
    return { ...(params as { task: object }).task, createdAt: 1, updatedAt: 1 };
  });
  const saved = await saveTask([local], {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    title: "Saved",
  });
  expect(saved.title).toBe("Saved");
  expect(persisted).toBe(true);
});

it("saves a local to-do item while an unrelated remote host cannot answer", async () => {
  vi.mocked(machineCapabilities).mockImplementation(async (machine) => {
    if (machine.id !== local.id) return new Promise(() => {});
    return [HOST_TASKS_TODO, HOST_TASK_CONTINUATION];
  });
  vi.mocked(remoteRequest).mockImplementation(async (_id, _method, params) => ({
    ...(params as { task: object }).task,
    createdAt: 1,
    updatedAt: 1,
  }));
  const draft = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    machineId: local.id,
    title: "Do later",
  };
  const saved = await saveTask([remote, local], draft, "todo");
  expect(saved).toMatchObject({ machineId: local.id, title: "Do later", status: "todo" });
  expect(remoteRequest).toHaveBeenCalledWith(
    local.id,
    "tasks.save",
    expect.anything(),
    false,
    true,
  );
  expect(invoke).not.toHaveBeenCalled();
  expect(
    vi.mocked(machineCapabilities).mock.calls.every(([machine]) => machine.id === local.id),
  ).toBe(true);
});

it.each([
  { option: { budget: { maxAgentMinutes: 5 } }, message: "total run budget" },
  {
    option: {
      preflightRequirements: [{ kind: "source" as const, id: "sources/input.md", required: true }],
    },
    message: "preparation requirements",
  },
])(
  "rejects unsupported harness options before registering a project: $message",
  async ({ option, message }) => {
    vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION]);
    const draft = {
      ...newTaskDraft("G:/app", "codex", "codex:test"),
      title: "Checked work",
      ...option,
    };
    await expect(saveTask([local], draft)).rejects.toThrow(message);
    expect(remoteRequest).not.toHaveBeenCalled();
    expect(machineProjects).not.toHaveBeenCalled();
  },
);

it("serializes a cleared budget explicitly and preserves reviewer configuration", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([
    HOST_TASK_CONTINUATION,
    "tasks.run-budget",
    "tasks.preflight",
  ]);
  vi.mocked(remoteRequest).mockImplementation(async (_id, _method, params) => ({
    ...(params as { task: object }).task,
    status: "todo",
    createdAt: 1,
    updatedAt: 3,
  }));
  const reviewerConfig = {
    harness: "codex" as const,
    model: "review",
    modelSettings: { effort: "high" },
    instructions: "Check each criterion",
  };
  const draft = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    id: "existing",
    title: "Checked work",
    budget: undefined,
    reviewerConfig,
  };
  await saveTask([local], draft);
  expect(remoteRequest).toHaveBeenCalledWith(
    local.id,
    "tasks.save",
    { task: expect.objectContaining({ budget: {}, reviewerConfig }) },
    false,
    true,
  );
});

it("rejects a reviewer clear on an older host before project registration or any write", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION]);
  const draft = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    id: "existing",
    title: "Checked work",
    reviewerConfig: undefined,
  };
  await expect(saveTask([local], draft)).rejects.toThrow(taskClientErrors.machine());
  expect(remoteRequest).not.toHaveBeenCalled();
  expect(machineProjects).not.toHaveBeenCalled();
});

it("sends an explicit reviewer clear only to a host that advertises support", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([
    HOST_TASK_CONTINUATION,
    HOST_TASK_REVIEWER_PROFILE,
  ]);
  vi.mocked(remoteRequest).mockImplementation(async (_id, _method, params) => ({
    ...parseHostTask((params as { task: object }).task),
    status: "todo",
    createdAt: 1,
    updatedAt: 3,
  }));
  const draft = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    id: "existing",
    title: "Checked work",
    reviewerConfig: undefined,
  };
  const saved = await saveTask([local], draft);
  expect(remoteRequest).toHaveBeenCalledWith(
    local.id,
    "tasks.save",
    { task: expect.objectContaining({ reviewerConfig: null }) },
    false,
    true,
  );
  expect(saved.reviewerConfig).toBeUndefined();
});

it("sends the task as the editor opened it on an edit, never on a create", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION]);
  vi.mocked(remoteRequest).mockImplementation(async (_id, _method, params) => ({
    ...(params as { task: object }).task,
    status: "todo",
    createdAt: 1,
    updatedAt: 3,
  }));
  const opened: BoardTask = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    id: "existing",
    projectId: "p",
    title: "Original",
    maxRunMinutes: 0,
    status: "todo",
    createdAt: 1,
    updatedAt: 2,
    machineId: local.id,
    machineName: "this computer",
    stale: true,
    workspaceControlsSupported: true,
  };
  const draft = { ...draftFromTask(opened), title: "My edit" };
  expect(draft.expectedConfiguration).toMatchObject({ id: "existing", title: "Original" });
  expect(draft.expectedConfiguration).not.toBe(opened);
  for (const field of ["machineId", "machineName", "cwd", "stale", "workspaceControlsSupported"])
    expect(draft.expectedConfiguration).not.toHaveProperty(field);

  await saveTask([local], draft);
  const sentCall = vi.mocked(remoteRequest).mock.lastCall;
  expect(sentCall).toBeDefined();
  const sent = (sentCall![2] as { task: any }).task;
  expect(sent.title).toBe("My edit");
  expect(sent.expectedConfiguration).toEqual(draft.expectedConfiguration);

  // A create is keyed by its creation receipt; it must not carry an edit snapshot.
  await saveTask([local], {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    expectedConfiguration: draft.expectedConfiguration,
  });
  const createCall = vi.mocked(remoteRequest).mock.lastCall;
  expect(createCall).toBeDefined();
  const created = (createCall![2] as { task: any }).task;
  expect(created).not.toHaveProperty("expectedConfiguration");
});

it("checks preparation read-only and records owner evaluation against the current revision", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([HOST_TASK_CONTINUATION, "tasks.preflight"]);
  vi.mocked(remoteRequest).mockResolvedValue({ ready: true, checkedAt: 1, items: [] });
  const draft = { ...newTaskDraft("G:/app", "codex", "codex:test"), title: "Check preparation" };
  await expect(preflightTaskDraft([local], draft)).resolves.toMatchObject({ ready: true });
  expect(remoteRequest).toHaveBeenCalledWith(
    local.id,
    "tasks.preflight",
    expect.objectContaining({ task: expect.any(Object) }),
  );
  expect(vi.mocked(remoteRequest).mock.calls.some(([, method]) => method === "tasks.save")).toBe(
    false,
  );
  const task: BoardTask = {
    ...draft,
    maxRunMinutes: draft.maxRunMinutes ?? 0,
    id: "checked",
    projectId: "p",
    status: "done",
    createdAt: 1,
    updatedAt: 2,
    machineId: local.id,
    machineName: "this computer",
  };
  const evaluation = { accepted: true, reviewMinutes: 2, corrections: 1 };
  vi.mocked(remoteRequest).mockResolvedValue({
    ...task,
    evaluation: { ...evaluation, recordedAt: 3 },
    updatedAt: 3,
  });
  await recordTaskEvaluation(task, evaluation);
  expect(remoteRequest).toHaveBeenLastCalledWith(
    local.id,
    "tasks.evaluation.save",
    { taskId: task.id, expectedUpdatedAt: 2, evaluation },
    false,
    true,
  );
});

it("refuses to queue a to-do item on an older selected host", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([]);
  const draft = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    machineId: local.id,
    continueUntilDone: false,
  };
  await expect(saveTask([remote, local], draft, "todo")).rejects.toThrow(
    "Update bycoda Host on this computer to add to-do items",
  );
  expect(remoteRequest).not.toHaveBeenCalled();
  expect(machineProjects).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("replaces cleared host fields immediately when a blocked task is restarted", async () => {
  const task: BoardTask = {
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    id: "task",
    projectId: "p",
    status: "blocked",
    createdAt: 1,
    updatedAt: 2,
    machineId: local.id,
    machineName: "this computer",
    stale: true,
    error: "Earlier failure",
    stop: buildTaskStop({ code: "input_required", message: "Answer needed." }, 1),
    reviewer: { sessionId: "old-review", runId: "old-run", startedAt: 1 },
    verification: {
      review: { verdict: "fail", note: "Earlier failure", sessionId: "old-review" },
    },
    reviewRecheckSupported: true,
  };
  const {
    error,
    stop,
    reviewer,
    verification,
    stale,
    machineId,
    machineName,
    cwd,
    reviewRecheckSupported,
    ...host
  } = task;
  vi.mocked(remoteRequest).mockResolvedValue({ ...host, status: "queued", updatedAt: 3 });
  const result = await moveTask(task, "queued");
  expect(result).toMatchObject({
    status: "queued",
    machineId: local.id,
    cwd: "G:/app",
    reviewRecheckSupported: true,
  });
  for (const field of ["error", "needsInput", "reviewer", "verification", "stale"])
    expect(result).not.toHaveProperty(field);
});

it("sends the revisions it read with a reorder and ignores tasks the board does not hold", async () => {
  const queued = (id: string, updatedAt: number, reorderGuardSupported?: boolean): BoardTask => ({
    ...newTaskDraft("G:/app", "codex", "codex:test"),
    id,
    projectId: "p",
    maxRunMinutes: 0,
    status: "queued",
    createdAt: 1,
    updatedAt,
    machineId: local.id,
    machineName: "this computer",
    reorderGuardSupported,
  });
  const {
    reorderGuardSupported: _guard,
    machineId: _id,
    machineName: _name,
    ...first
  } = queued("first", 5);
  vi.mocked(remoteRequest).mockResolvedValue([
    { ...first, position: 0, updatedAt: 9 },
    // A task hidden from this board that the Host renumbered.
    { ...first, id: "hidden", position: 1, updatedAt: 9 },
  ]);
  const board = [queued("second", 7, true), queued("first", 5, true)];
  const result = await reorderTasks(board);
  expect(remoteRequest).toHaveBeenCalledWith(
    local.id,
    "tasks.reorder",
    { taskIds: ["second", "first"], expectedUpdatedAt: { second: 7, first: 5 } },
    false,
    true,
  );
  expect(result.map((task) => task.id)).toEqual(["first"]);
  expect(result[0]).toMatchObject({ updatedAt: 9, reorderGuardSupported: true });

  // An older Host rejects unknown params, so it receives only the id list.
  vi.mocked(remoteRequest).mockClear();
  await reorderTasks([queued("second", 7, true), queued("first", 5)]);
  expect(vi.mocked(remoteRequest).mock.calls[0][2]).toEqual({ taskIds: ["second", "first"] });
});
