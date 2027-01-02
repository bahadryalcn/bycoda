import { useRef } from "react";
import type { RemoteMachine } from "../../connections";
import { t } from "../../../shared/i18n";
import {
  type BoardTask,
  deleteTask,
  draftFromTask,
  moveTask,
  reorderTasks,
  saveTask,
  startTask,
  type TaskDraft,
  tasksInColumn,
} from "../model/taskClient";
import {
  canMoveTask,
  EMPTY_PROMPT_ERROR,
  hasUnmergedBranch,
  taskColumn,
  type TaskColumn,
  type TaskStatus,
} from "../model/hostTasks";
import { isConfigurationConflict } from "../model/configurationConflict";
import type { SprintBoardController } from "../model/sprintClient";
import { workspaceOperationKey, workspaceRequest } from "../../workspaces/public/workspaceClient";
import { taskWorkspaceState } from "../../workspaces/public/taskWorkspaceState";
import { columnLabel } from "../model/taskColumnLabel";
import type { PlanningRecovery, useTaskBoardOperations } from "./useTaskBoardOperations";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { workCrewId } from "../../../shared/model/host-contracts/work-executor";
import { canReturnToTodo } from "../model/taskRules";
import { saveBoardTask } from "../model/workComposeClient";

/** The board's task mutations: move, reorder, save, delete and edit, each writing the
 * host's answer back through `put` so a later poll cannot roll it back. */
export function useTaskMutations({
  ops,
  put,
  machines,
  displayedTasks,
  setDraft,
  currentSprint,
  sprintBoard,
  addPlanningRecovery,
}: {
  ops: ReturnType<typeof useTaskBoardOperations>;
  put: {
    task: (task: BoardTask) => void;
    tasks: (tasks: BoardTask[]) => void;
    remove: (task: BoardTask) => void;
  };
  machines: RemoteMachine[];
  displayedTasks: readonly BoardTask[];
  setDraft: (draft: TaskDraft | null) => void;
  currentSprint: { id: string } | undefined;
  sprintBoard: SprintBoardController;
  addPlanningRecovery: (item: PlanningRecovery) => void;
}) {
  const { setError, reportError, saving, setSaving, acting, act, refresh, confirm } = ops;
  const { task: putTask, tasks: putTasks, remove: removeTask } = put;
  const savingRef = useRef(false);
  const report = (reason: unknown) => reportError(reason);

  const actOnTask = (task: BoardTask, action: () => Promise<BoardTask>) =>
    act(task, action, putTask);

  const onMove = (task: BoardTask, to: TaskStatus) => {
    if (to === "done" && hasUnmergedBranch(task)) {
      const workspaceId = taskWorkspaceState(task).workspaceId;
      if (!workspaceId) {
        setError(
          t(
            "Update bycoda Host to mark this work finished without merging. Review changes separately to approve delivery.",
          ),
        );
        return;
      }
      act(task, async () => {
        const workspace = await workspaceRequest(
          "workspaces.get",
          { workspaceId },
          { cwd: task.cwd },
        );
        if (!workspace) throw new Error(t("Workspace not found"));
        return workspaceRequest(
          "workspaces.finish",
          {
            workspaceId,
            expectedRevision: workspace.revision,
            idempotencyKey: workspaceOperationKey(),
          },
          { cwd: task.cwd },
        );
      }).catch(report);
      return;
    }
    if (to === "queued" && !task.prompt.trim()) {
      setError(EMPTY_PROMPT_ERROR);
      return;
    }
    actOnTask(task, () =>
      to === "queued" && task.workspaceControlsSupported ? startTask(task) : moveTask(task, to),
    ).catch(report);
  };
  const onTaskDrop = async (task: BoardTask, column: TaskColumn, before?: BoardTask) => {
    if (acting || task.stale) return;
    if (taskColumn(task.status) !== column) {
      if (
        !canMoveTask(task.status, column, task.crewRunId ?? workCrewId(task)) ||
        (column === "todo" && !canReturnToTodo(task))
      )
        return;
      if (
        (column === "blocked" ||
          (column === "done" && hasUnmergedBranch(task)) ||
          (task.status === "review" && column === "queued")) &&
        !(await confirm({
          title: t("Move task"),
          message: t("Move this task to {p0}?", { p0: columnLabel(column) }),
          confirmLabel: t("Move"),
          danger: false,
        }))
      )
        return;
      onMove(task, column);
      return;
    }
    if (!task.workspaceControlsSupported) return;
    if (column !== "todo" && column !== "queued") return;
    const ordered = tasksInColumn(displayedTasks, column).filter(
      (item) => item.machineId === task.machineId && item.status === task.status,
    );
    const from = ordered.findIndex((item) => item.id === task.id);
    if (from < 0 || before?.id === task.id || ordered.some((item) => item.stale)) return;
    if (before && (before.machineId !== task.machineId || before.status !== task.status)) return;
    const [moving] = ordered.splice(from, 1);
    const index = before ? ordered.findIndex((item) => item.id === before.id) : ordered.length;
    if (index < 0 || index === from || !moving) return;
    ordered.splice(index, 0, moving);
    await act(task, () => reorderTasks(ordered), putTasks);
  };

  /** `queued` starts a new task right away; `save` keeps an edited task's status. */
  const onSave = async (mode: "todo" | "queued" | "save", draft: TaskDraft) => {
    if (savingRef.current || saving) return;
    savingRef.current = true;
    setSaving(true);
    try {
      let saved = await saveBoardTask(machines, draft, mode === "todo" ? "todo" : "queued");
      // Creation already succeeded. Publish that identity and retire the creation
      // draft before the separate start request, whose transport may fail even
      // after the host accepted it. Recovery uses this task's board controls.
      putTask(saved);
      setDraft(null);
      if (!draft.id && currentSprint && sprintBoard.supported) {
        // A failed assignment keeps its own recovery row and does not hold back the
        // start the owner asked for; the row retries only the sprint assignment.
        await sprintBoard.plan(saved, currentSprint.id).catch((reason: unknown) =>
          addPlanningRecovery({
            id: `task:${saved.machineId}:${saved.id}`,
            title: saved.title,
            sprintId: currentSprint.id,
            reason: presentRemoteError(reason, { explicit: true }),
            task: saved,
          }),
        );
      }
      if (mode === "queued" && saved.workspaceControlsSupported) {
        saved = await startTask(saved);
        putTask(saved);
      }
      setError(null);
      refresh().catch(report);
    } catch (reason: unknown) {
      setError(presentRemoteError(reason, { explicit: true }));
      // The form keeps its draft; the board shows what the other client saved.
      if (isConfigurationConflict(reason)) refresh().catch(report);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onDelete = async (task: BoardTask) => {
    const discard = hasUnmergedBranch(task);
    await confirm({
      title: t("Delete task"),
      message: discard
        ? t("Delete “{p0}”? Its work on {p1} was never merged, and the branch will be discarded.", {
            p0: task.title,
            p1: task.branch,
          })
        : t("Delete “{p0}”?", { p0: task.title }),
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        await deleteTask(task, discard);
        removeTask(task);
        setError(null);
        refresh().catch(report);
      },
    });
  };

  const onEdit = (task: BoardTask) => {
    setError(null);
    setDraft(draftFromTask(task));
  };

  /** Saves a new title and description from the detail panel; returns inline error on failure. */
  const onSaveDetails = async (
    task: BoardTask,
    title: string,
    prompt: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const saved = await saveTask(machines, { ...draftFromTask(task), title, prompt });
      putTask(saved);
      setError(null);
      refresh().catch(report);
      return { ok: true };
    } catch (reason: unknown) {
      if (isConfigurationConflict(reason)) refresh().catch(report);
      return { ok: false, error: presentRemoteError(reason, { explicit: true }) };
    }
  };

  return { actOnTask, onMove, onTaskDrop, onSave, onDelete, onEdit, onSaveDetails };
}
