import { beforeEach, expect, it, vi } from "vitest";
import type { BoardTask, TaskDraft } from "../model/taskClient";
import type { SprintBoardController } from "../model/sprintClient";
import { useTaskMutations } from "./TasksViewMutations";
import type { useTaskBoardOperations } from "./useTaskBoardOperations";

const client = vi.hoisted(() => ({ saveTask: vi.fn(), startTask: vi.fn() }));
vi.mock("../model/taskClient", async (original) => ({
  ...(await original<typeof import("../model/taskClient")>()),
  saveTask: client.saveTask,
  startTask: client.startTask,
}));

// The board's mutations call no React hook, so a test can build them without a component.
const taskMutations = useTaskMutations;

const saved = {
  id: "t1",
  machineId: "local",
  title: "Write docs",
  workspaceControlsSupported: true,
} as BoardTask;

function setup(plan: SprintBoardController["plan"]) {
  const ops = {
    setError: vi.fn(),
    reportError: vi.fn(),
    saving: false,
    setSaving: vi.fn(),
    acting: null,
    act: vi.fn(),
    refresh: vi.fn(async () => {}),
    confirm: vi.fn(),
  } as unknown as ReturnType<typeof useTaskBoardOperations>;
  const put = { task: vi.fn(), tasks: vi.fn(), remove: vi.fn() };
  const addPlanningRecovery = vi.fn();
  const mutations = taskMutations({
    ops,
    put,
    machines: [],
    displayedTasks: [],
    setDraft: vi.fn(),
    currentSprint: { id: "s1" },
    sprintBoard: { supported: true, plan } as unknown as SprintBoardController,
    addPlanningRecovery,
  });
  return { mutations, put, addPlanningRecovery, ops };
}

beforeEach(() => {
  client.saveTask.mockReset().mockResolvedValue(saved);
  client.startTask.mockReset().mockResolvedValue({ ...saved, status: "queued" });
});

it("still starts a saved task when its sprint assignment fails", async () => {
  const { mutations, put, addPlanningRecovery } = setup(
    vi.fn(async () => {
      throw new Error("sprint offline");
    }),
  );

  await mutations.onSave("queued", { title: "Write docs" } as TaskDraft);

  expect(client.startTask).toHaveBeenCalledWith(saved);
  expect(put.task).toHaveBeenLastCalledWith(expect.objectContaining({ status: "queued" }));
  expect(addPlanningRecovery).toHaveBeenCalledWith(
    expect.objectContaining({ id: "task:local:t1", sprintId: "s1", task: saved }),
  );
});

it("keeps the sprint recovery when the start after a failed assignment fails too", async () => {
  client.startTask.mockRejectedValue(new Error("start refused"));
  const { mutations, addPlanningRecovery, ops } = setup(
    vi.fn(async () => {
      throw new Error("sprint offline");
    }),
  );

  await mutations.onSave("queued", { title: "Write docs" } as TaskDraft);

  expect(addPlanningRecovery).toHaveBeenCalledTimes(1);
  expect(ops.setError).toHaveBeenLastCalledWith(expect.stringContaining("start refused"));
});
