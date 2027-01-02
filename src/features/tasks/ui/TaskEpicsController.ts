import { useMemo, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { taskMatchesProject } from "../model/taskBoardScope";
import type { RemoteMachine } from "../../connections";
import { isProjectLockedIn, type LockSnapshot } from "../../group-lock/public/lockState";
import type { EpicSettings } from "../model/hostEpics";
import { type BoardEpic, cancelEpic, deleteEpic, epicKey, updateEpic } from "../model/epicClient";
import type { BackgroundSessionTarget } from "../model/backgroundSession";
import type { TaskBoardOperations } from "./useTaskBoardOperations";
import { presentRemoteError } from "../../connections/public/remoteFailure";

export const ALL_EPICS = "all";

type EpicScope = {
  projectFilter: string;
  lock: LockSnapshot;
  machines: RemoteMachine[];
  machineId?: string;
};

/** The board's epics and their actions. The epics themselves are the board query's; this keeps
 * only the one being edited, and puts every host-confirmed epic back into that query through
 * `putEpic` / `removeEpic`. New epics are made in the work composer. */
export function useTaskEpics({
  ops,
  scope,
  stored,
  putEpic,
  removeEpic,
  filter,
  setFilter,
  openSession,
}: {
  ops: TaskBoardOperations;
  scope: EpicScope;
  stored: BoardEpic[];
  putEpic: (saved: BoardEpic) => void;
  removeEpic: (removed: BoardEpic) => void;
  filter: string;
  setFilter: (value: string) => void;
  openSession: (target: BackgroundSessionTarget) => void;
}) {
  const { saving, setSaving, setError, refresh, act, confirm } = ops;
  const { projectFilter, lock, machines, machineId } = scope;
  const report = (reason: unknown) => setError(presentRemoteError(reason, { explicit: true }));
  const [editing, setEditing] = useState<BoardEpic | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [sessionsFor, setSessionsFor] = useState<BoardEpic | null>(null);
  const savingRef = useRef(false);
  const epics = useMemo(
    () =>
      stored.filter(
        (epic) =>
          (!machineId || epic.machineId === machineId) &&
          !epic.projects.some((project) => isProjectLockedIn(lock, project.cwd)) &&
          epic.projects.some((project) =>
            taskMatchesProject(
              { machineId: epic.machineId, projectId: project.id, cwd: project.cwd },
              projectFilter,
              machines,
            ),
          ),
      ),
    [lock, stored, projectFilter, machines, machineId],
  );

  const actOn = (epic: BoardEpic, action: () => Promise<BoardEpic>) =>
    act({ id: `goal:${epicKey(epic.machineId, epic.id)}` }, action, putEpic);

  const remove = async (epic: BoardEpic) => {
    await confirm({
      title: t("Delete epic"),
      message: t("Delete the epic “{p0}”? Its tasks stay on the board.", { p0: epic.title }),
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        await deleteEpic(epic);
        removeEpic(epic);
        if (filter === epicKey(epic.machineId, epic.id)) setFilter(ALL_EPICS);
        setError(null);
        refresh().catch(report);
      },
    });
  };

  const cancel = (epic: BoardEpic) => {
    confirm({
      title: t("Cancel epic"),
      message: t("Cancel the epic “{p0}”? Its running tasks are stopped; their branches stay.", {
        p0: epic.title,
      }),
      confirmLabel: t("Cancel epic"),
    })
      .then((ok) => (ok ? actOn(epic, () => cancelEpic(epic)) : undefined))
      .catch(report);
  };

  const openPlanner = (epic: BoardEpic) => {
    const lead = epic.projects.find((project) => project.id === epic.leadProjectId);
    if (!epic.plannerSessionId || !lead) return;
    openSession({
      machineId: epic.machineId,
      cwd: lead.cwd,
      projectId: lead.id,
      sessionId: epic.plannerSessionId,
    });
  };

  const openFinal = (epic: BoardEpic) => {
    const lead = epic.projects.find((project) => project.id === epic.leadProjectId);
    if (lead && epic.finalAcceptance?.sessionId)
      openSession({
        machineId: epic.machineId,
        cwd: lead.cwd,
        projectId: lead.id,
        sessionId: epic.finalAcceptance.sessionId,
      });
  };

  const saveSettings = async (settings: EpicSettings) => {
    if (savingRef.current || saving || !editing) return;
    savingRef.current = true;
    setSaving(true);
    setSettingsError(null);
    try {
      putEpic(await updateEpic(editing, settings));
      setEditing(null);
      refresh().catch(report);
    } catch (reason) {
      setSettingsError(presentRemoteError(reason, { explicit: true }));
      refresh().catch(report);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return {
    epics,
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
    startEditing: (epic: BoardEpic) => {
      setSettingsError(null);
      setEditing(epic);
    },
    stopEditing: () => setEditing(null),
  };
}

export type TaskEpicsController = ReturnType<typeof useTaskEpics>;
