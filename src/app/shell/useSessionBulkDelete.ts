import { errorText } from "../../shared/lib/errors";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  refreshRemoteProjectSessions,
  remoteRequest,
  sessionAccessForMachine,
  type useRemoteProjectSessions,
} from "../../features/connections/model/connections";
import type { remoteProjectFor } from "../../features/connections/model/remoteProjects";
import { forgetRemoteQueue } from "../../features/connections/model/useRemoteQueue";
import {
  bulkDeleteNotice,
  bulkDeleteNoticeTextWith,
  deleteSessionsInBulk,
  splitRunningSessions,
  type BulkDeleteNotice,
} from "../../features/sessions/model/bulkSessionDelete";
import { confirmSessionDelete } from "../../features/sessions/model/confirmSessionDelete";
import { t, useT } from "../../shared/i18n";
import { newRequestId } from "../../shared/lib/id/requestId";
import type { HostSession, HostSessionSummary } from "../../features/connections/model/protocol";
import type { SessionAccess } from "../../features/connections/model/sessionAccess";
import {
  observeRemoteStop,
  requestRemoteStop,
} from "../../features/connections/model/remoteTurnStop";
import { shownRun } from "../workspace/control/shownRuns";
import {
  confirmStopForRemoval,
  waitForRemovalStop,
} from "../workspace/sessions/historySessionRemoval";

export type SessionBulkDeleteOptions = {
  cwd: string;
  sessions?: readonly { id: string; title?: string }[];
  remoteProject: boolean;
  remote: ReturnType<typeof useRemoteProjectSessions>;
  hostProject: ReturnType<typeof remoteProjectFor>;
  /** Sessions that are working or waiting for approval; never deleted in bulk. */
  runningSessionIds: ReadonlySet<string>;
  onDeleteLocalSessionNow?: (
    sessionId: string,
    skipWorktreeConfirm?: boolean,
    reviewedRunId?: string,
  ) => Promise<boolean>;
  onDeleteSessions?: (sessionIds: readonly string[]) => void;
  onRemoteSessionDeleted?: (sessionId: string) => void;
  /** Called with the sessions that were really deleted. */
  onDeleted: (deletedIds: ReadonlySet<string>) => void;
};

type DeleteProgress = {
  cwd: string;
  completed: number;
  total: number;
  sessionIds: readonly string[];
  title: string;
};

/** A machine's desktop takes queued deletions on its next heartbeat; sending
 * several at once lets one heartbeat carry them instead of one per conversation. */
const REMOTE_DELETE_CONCURRENCY = 8;

/** A remote card has a Host id even when it has no desktop tab. Keep the reviewed owner and run. */
async function stopRemoteCard(
  access: SessionAccess,
  machineId: string,
  environmentId: string,
  row: HostSessionSummary,
  runId: string,
  viewId: string,
) {
  const { id: sessionId, authorityGeneration } = row;
  const read = () =>
    remoteRequest<HostSession>(
      machineId,
      "sessions.get",
      { sessionId, preview: true, summary: true },
      true,
      true,
      environmentId,
    );
  const check = (state: HostSession) => {
    if (
      state.session.id !== sessionId ||
      state.authorityGeneration !== authorityGeneration ||
      state.projectId !== row.projectId ||
      (state.status === "running" && state.runId !== runId)
    )
      throw new Error(t("Wait for the current run to finish."));
  };
  const current = await read();
  check(current);
  if (current.status !== "running") return;
  await requestRemoteStop({
    viewId,
    runKey: viewId,
    runId,
    read,
    dispatch: () =>
      access.dispatch({
        type: "cancel",
        sessionId,
        runId,
        authorityGeneration,
        commandId: newRequestId(),
      }),
    // A stale "running" is removable. The delete itself checks for a real run.
    onUnconfirmed: () => {},
  });
  const after = await read();
  observeRemoteStop(viewId, after);
  check(after);
  await waitForRemovalStop(viewId, false);
  if (after.status === "running") check(await read());
}

type BulkDeleteRun = {
  cwd: string;
  sessions: SessionBulkDeleteOptions["sessions"];
  remote: SessionBulkDeleteOptions["remote"];
  remoteProject: boolean;
  deletable: readonly string[];
  running: readonly string[];
  stopRunId?: string;
  deleteOne: (sessionId: string) => Promise<void | boolean>;
  isRunning: (sessionId: string) => boolean;
  /** Called first in the cleanup, before progress clears. */
  release: () => void;
  onDeleted: SessionBulkDeleteOptions["onDeleted"];
  setBulkNotice: (notice: BulkDeleteNotice | null) => void;
  setDeleteProgress: Dispatch<SetStateAction<DeleteProgress | null>>;
  setDeleteNoticeCwd: (cwd: string) => void;
  setDeleteNoticeError: (error: boolean) => void;
  setDeleteNoticeSuccess: (success: boolean) => void;
};

/** Confirms and runs one bulk delete; every failure becomes the notice, so it never rejects. */
async function runBulkDelete({
  cwd,
  sessions,
  remote,
  remoteProject,
  deletable,
  running,
  stopRunId,
  deleteOne,
  isRunning,
  release,
  onDeleted,
  setBulkNotice,
  setDeleteProgress,
  setDeleteNoticeCwd,
  setDeleteNoticeError,
  setDeleteNoticeSuccess,
}: BulkDeleteRun): Promise<void> {
  try {
    const title =
      deletable.length === 1
        ? (remoteProject ? remote.sessions : sessions)?.find((entry) => entry.id === deletable[0])
            ?.title
        : undefined;
    const confirmed = stopRunId
      ? await confirmStopForRemoval(title || t("Conversation"), "delete")
      : await confirmSessionDelete({
          count: deletable.length,
          title,
          skippedRunning: running.length,
        });
    if (!confirmed) return;
    setBulkNotice(null);
    setDeleteNoticeCwd(cwd);
    setDeleteProgress({
      cwd,
      completed: 0,
      total: deletable.length,
      sessionIds: deletable,
      title: sessions?.find((entry) => entry.id === deletable[0])?.title || t("Deleting…"),
    });
    const result = await deleteSessionsInBulk(deletable, {
      isRunning,
      deleteOne: (id) => {
        setDeleteProgress(
          (progress) =>
            progress && {
              ...progress,
              title: sessions?.find((entry) => entry.id === id)?.title || t("Deleting…"),
            },
        );
        return deleteOne(id);
      },
      onProgress: (completed, total) =>
        setDeleteProgress((progress) => progress && { ...progress, completed, total }),
      concurrency: remoteProject ? REMOTE_DELETE_CONCURRENCY : 1,
    });
    setDeleteNoticeError(result.failed.length > 0);
    setDeleteNoticeSuccess(
      result.deleted.length > 0 &&
        result.failed.length === 0 &&
        running.length === 0 &&
        result.skipped.length === 0,
    );
    setBulkNotice(
      bulkDeleteNotice({
        ...result,
        skipped: [...running, ...result.skipped],
      }),
    );
    onDeleted(new Set(result.deleted));
  } catch (error) {
    setDeleteNoticeSuccess(false);
    setDeleteNoticeCwd(cwd);
    setDeleteNoticeError(true);
    setBulkNotice({
      kind: "text",
      text: t("Could not delete sessions: {p0}", {
        p0: errorText(error),
      }),
    });
  } finally {
    release();
    setDeleteProgress(null);
    if (remoteProject) refreshRemoteProjectSessions();
  }
}

/**
 * Bulk session deletion: the confirmation, per-session progress and the result
 * notice. The running set is read when a delete reaches each session, so a
 * conversation that starts running while the confirmation is open is left alone.
 */
export function useSessionBulkDelete({
  cwd,
  sessions,
  remoteProject,
  remote,
  hostProject,
  runningSessionIds,
  onDeleteLocalSessionNow,
  onDeleteSessions,
  onRemoteSessionDeleted,
  onDeleted,
}: SessionBulkDeleteOptions) {
  const [bulkNotice, setBulkNotice] = useState<BulkDeleteNotice | null>(null);
  const [deleteProgress, setDeleteProgress] = useState<DeleteProgress | null>(null);
  const [deleteNoticeError, setDeleteNoticeError] = useState(false);
  const [deleteNoticeSuccess, setDeleteNoticeSuccess] = useState(false);
  const [deleteNoticeCwd, setDeleteNoticeCwd] = useState(cwd);
  const bulkDeleteActive = useRef(false);
  const runningRef = useRef(runningSessionIds);
  const stopping = useRef<{ sessionId: string; viewId: string; environmentId: string } | null>(
    null,
  );
  // Reflect current activity in the pending selection, including cards with no open pane.
  useLayoutEffect(() => {
    runningRef.current = runningSessionIds;
    const pending = stopping.current;
    if (pending && pending.environmentId === remote.machine?.environmentId) {
      const state = remote.sessions.find((entry) => entry.id === pending.sessionId);
      if (state) observeRemoteStop(pending.viewId, state);
    }
  });
  const dismissBulkNotice = useCallback(() => setBulkNotice(null), []);
  useEffect(() => {
    if (!bulkNotice || !deleteNoticeSuccess || deleteProgress) return;
    const timer = window.setTimeout(dismissBulkNotice, 10_000);
    return () => window.clearTimeout(timer);
  }, [bulkNotice, deleteNoticeSuccess, deleteProgress, dismissBulkNotice]);

  const bulkDeleteSessions = async (sessionIds: readonly string[]) => {
    if (bulkDeleteActive.current || sessionIds.length === 0) return;
    const authorityById = new Map(
      remote.sessions.map((entry) => [entry.id, entry.authorityGeneration]),
    );
    const machine = remote.machine;
    if (remoteProject && (!machine || !hostProject)) {
      setDeleteNoticeSuccess(false);
      setDeleteNoticeCwd(cwd);
      setDeleteNoticeError(true);
      setBulkNotice({
        kind: "text",
        text: t("Connect this project's machine to delete its sessions."),
      });
      return;
    }
    const single = sessionIds.length === 1 ? sessionIds[0] : undefined;
    const row = remoteProject ? remote.sessions.find((entry) => entry.id === single) : undefined;
    let stopRunId: string | undefined;
    if (single && runningRef.current.has(single)) {
      if (!remoteProject) stopRunId = shownRun(single);
      else if (row?.status === "running") stopRunId = row.runId;
    }
    const deleteOne =
      remoteProject && machine && hostProject
        ? async (sessionId: string) => {
            const { environmentId, projectId } = hostProject;
            const access = sessionAccessForMachine(machine.id, false, true, environmentId);
            if (stopRunId && row) {
              const viewId = `${environmentId}:${sessionId}:${stopRunId}`;
              stopping.current = { sessionId, viewId, environmentId };
              await stopRemoteCard(access, machine.id, environmentId, row, stopRunId, viewId);
            }
            await access.delete(sessionId, projectId, authorityById.get(sessionId));
            forgetRemoteQueue(sessionId);
            onRemoteSessionDeleted?.(sessionId);
          }
        : onDeleteLocalSessionNow
          ? (sessionId: string) =>
              stopRunId
                ? onDeleteLocalSessionNow(sessionId, false, stopRunId)
                : single
                  ? onDeleteLocalSessionNow(sessionId, false)
                  : onDeleteLocalSessionNow(sessionId)
          : undefined;
    if (!deleteOne) {
      // Without the reporting delete, only a handler that asks first may run.
      onDeleteSessions?.(sessionIds);
      return;
    }
    const { deletable, running } = stopRunId
      ? { deletable: sessionIds, running: [] }
      : splitRunningSessions(sessionIds, runningRef.current);
    if (deletable.length === 0) {
      setDeleteNoticeSuccess(false);
      setDeleteNoticeCwd(cwd);
      setDeleteNoticeError(false);
      setBulkNotice(bulkDeleteNotice({ deleted: [], skipped: running, failed: [] }));
      return;
    }
    bulkDeleteActive.current = true;
    await runBulkDelete({
      cwd,
      sessions,
      remote,
      remoteProject,
      deletable,
      running,
      stopRunId,
      deleteOne,
      isRunning: (id) => !stopRunId && runningRef.current.has(id),
      release: () => {
        stopping.current = null;
        bulkDeleteActive.current = false;
      },
      onDeleted,
      setBulkNotice,
      setDeleteProgress,
      setDeleteNoticeCwd,
      setDeleteNoticeError,
      setDeleteNoticeSuccess,
    });
  };

  const translate = useT();
  return {
    // Words are produced here, at render, so the notice follows the owner's language.
    bulkNotice: bulkNotice ? bulkDeleteNoticeTextWith(bulkNotice, translate) : null,
    deleteProgress,
    deleteNoticeError,
    deleteNoticeSuccess,
    deleteNoticeCwd,
    deleting: deleteProgress !== null,
    dismissBulkNotice,
    bulkDeleteSessions,
  };
}
