import { useMemo, useState } from "react";
import { t } from "../../../shared/i18n";
import { taskMatchesProject } from "../model/taskBoardScope";
import type { RemoteMachine } from "../../connections";
import { isProjectLockedIn, type LockSnapshot } from "../../group-lock/public/lockState";
import type { GoalSettings } from "../model/hostGoals";
import {
  type BoardGoal,
  cancelGoal,
  deleteGoal,
  goalKey,
  updateGoal,
} from "../model/goalClient";
import type { BackgroundSessionTarget } from "../model/backgroundSession";
import type { TaskBoardOperations } from "./useTaskBoardOperations";
import { presentRemoteError } from "../../connections/public/remoteFailure";

export const ALL_GOALS = "all";

type GoalScope = {
  projectFilter: string;
  lock: LockSnapshot;
  machines: RemoteMachine[];
  machineId?: string;
};

/** The board's epics and their actions. The epics themselves are the board query's; this keeps
 * only the one being edited, and puts every host-confirmed epic back into that query through
 * `putGoal` / `removeGoal`. New epics are made in the work composer. */
export function useTaskGoals({
  ops,
  scope,
  stored,
  putGoal,
  removeGoal,
  filter,
  setFilter,
  openSession,
}: {
  ops: TaskBoardOperations;
  scope: GoalScope;
  stored: BoardGoal[];
  putGoal: (saved: BoardGoal) => void;
  removeGoal: (removed: BoardGoal) => void;
  filter: string;
  setFilter: (value: string) => void;
  openSession: (target: BackgroundSessionTarget) => void;
}) {
  const { saving, setSaving, setError, refresh, act, confirm } = ops;
  const { projectFilter, lock, machines, machineId } = scope;
  const report = (reason: unknown) => setError(presentRemoteError(reason, { explicit: true }));
  const [editing, setEditing] = useState<BoardGoal | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [sessionsFor, setSessionsFor] = useState<BoardGoal | null>(null);
  const goals = useMemo(
    () =>
      stored.filter(
        (goal) =>
          (!machineId || goal.machineId === machineId) &&
          !goal.projects.some((project) => isProjectLockedIn(lock, project.cwd)) &&
          goal.projects.some((project) =>
            taskMatchesProject(
              { machineId: goal.machineId, projectId: project.id, cwd: project.cwd },
              projectFilter,
              machines,
            ),
          ),
      ),
    [lock, stored, projectFilter, machines, machineId],
  );

  const actOn = (goal: BoardGoal, action: () => Promise<BoardGoal>) =>
    act({ id: `goal:${goalKey(goal.machineId, goal.id)}` }, action, putGoal);

  const remove = async (goal: BoardGoal) => {
    await confirm({
      title: t("Delete epic"),
      message: t("Delete the epic “{p0}”? Its tasks stay on the board.", { p0: goal.title }),
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        await deleteGoal(goal);
        removeGoal(goal);
        if (filter === goalKey(goal.machineId, goal.id)) setFilter(ALL_GOALS);
        setError(null);
        refresh().catch(report);
      },
    });
  };

  const cancel = (goal: BoardGoal) => {
    confirm({
      title: t("Cancel epic"),
      message: t("Cancel the epic “{p0}”? Its running tasks are stopped; their branches stay.", {
        p0: goal.title,
      }),
      confirmLabel: t("Cancel epic"),
    })
      .then((ok) => (ok ? actOn(goal, () => cancelGoal(goal)) : undefined))
      .catch(report);
  };

  const openPlanner = (goal: BoardGoal) => {
    const lead = goal.projects.find((project) => project.id === goal.leadProjectId);
    if (!goal.plannerSessionId || !lead) return;
    openSession({
      machineId: goal.machineId,
      cwd: lead.cwd,
      projectId: lead.id,
      sessionId: goal.plannerSessionId,
    });
  };

  const openFinal = (goal: BoardGoal) => {
    const lead = goal.projects.find((project) => project.id === goal.leadProjectId);
    if (lead && goal.finalAcceptance?.sessionId)
      openSession({
        machineId: goal.machineId,
        cwd: lead.cwd,
        projectId: lead.id,
        sessionId: goal.finalAcceptance.sessionId,
      });
  };

  const saveSettings = async (settings: GoalSettings) => {
    if (saving || !editing) return;
    setSaving(true);
    setSettingsError(null);
    try {
      putGoal(await updateGoal(editing, settings));
      setEditing(null);
      refresh().catch(report);
    } catch (reason) {
      setSettingsError(presentRemoteError(reason, { explicit: true }));
      refresh().catch(report);
    } finally {
      setSaving(false);
    }
  };

  return {
    goals,
    report,
    editing,
    settingsError,
    sessionsFor,
    setSessionsFor,
    actOn,
    remove,
    cancel,
    openPlanner,
    openFinal,
    saveSettings,
    startEditing: (goal: BoardGoal) => {
      setSettingsError(null);
      setEditing(goal);
    },
    stopEditing: () => setEditing(null),
  };
}

export type TaskGoalsController = ReturnType<typeof useTaskGoals>;
