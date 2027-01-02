import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { BoardTask, TaskDraft } from "../model/taskClient";
import type { SprintBoardController } from "../model/sprintClient";
import { useTaskMutations } from "./TasksViewMutations";
import type { useTaskBoardOperations } from "./useTaskBoardOperations";

const client = vi.hoisted(() => ({ saveTask: vi.fn(), startTask: vi.fn() }));
vi.mock("../model/taskClient", async (original) => ({
  ...(await original<typeof import("../model/taskClient")>()),
  startTask: client.startTask,
}));
// A board save goes through `saveBoardTask` (work.compose for creates on a current Host).
vi.mock("../model/workComposeClient", () => ({ saveBoardTask: client.saveTask }));

/** The mutations hold a submit guard in a ref, so one render builds them. */
function taskMutations(input: Parameters<typeof useTaskMutations>[0]) {
  let mutations!: ReturnType<typeof useTaskMutations>;
  const Probe = () => {
    mutations = useTaskMutations(input);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  return mutations;
}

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

it("saves a to-do create through the board save, then plans it into the sprint", async () => {
  const plan = vi.fn<SprintBoardController["plan"]>();
  const { mutations } = setup(plan);
  const draft = { title: "Write docs" } as TaskDraft;
  await mutations.onSave("todo", draft);
  expect(client.saveTask).toHaveBeenCalledWith([], draft, "todo");
  expect(plan).toHaveBeenCalledWith(saved, "s1");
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
