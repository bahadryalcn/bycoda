import { errorText } from "../../../shared/lib/errors";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import {
  createElement,
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { confirmSessionDelete } from "../../../features/sessions/model/confirmSessionDelete";
import {
  createSessionRemover,
  type SessionRemovalWarning,
} from "../../../features/sessions/model/sessionRemoval";
import {
  dismissSessionDeletionStatus,
  setSessionDeletionStatus,
  type SessionDeletionStatus,
  type SessionDeletionStage,
  type SessionDeletionWarningKind,
} from "../../../features/sessions/model/sessionDeletionStatus";
import { type SessionDeleteChoice } from "../../../features/sessions/ui/DeleteSessionDialog";
import { type Session, sessionDisplayTitle } from "../../../features/sessions/model/session";
import {
  mergeHistorySummary,
  summaryFromSession,
} from "../../../features/sessions/data/sessionHistory";
import { type SessionSummary } from "../../../features/sessions/data/sessionStore";
import { releaseOrchestrationWorker } from "../../../features/orchestration/model/orchestrationWorkspace";
import { isRemoteProjectPath, sameProjectPath } from "../../../features/projects/model/recents";
import {
  listWorktrees,
  worktreeSessionIds,
} from "../../../features/source-control/model/worktrees";
import { worktreeFocus } from "../../../features/source-control/model/worktreeFocus";
import { confirmCloseTerminals } from "../../../features/terminal/model/terminalClose";
import {
  isFilesystemTab,
  leafIds,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import { pathKey } from "../../../shared/lib/paths";
import {
  confirmStopForRemoval,
  removeIdleSessions,
  runningForRemoval,
} from "./historySessionRemoval";
import { splitRunningSessions } from "../../../features/sessions/model/bulkSessionDelete";
import { remoteSessionFor } from "../../../features/connections/model/connections";
import { shownRun } from "../control/shownRuns";
import { confirmDiscardUnsaved } from "../helpers/appHelpers";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { filesInWorkspaceTabs } from "../helpers/tabHelpers";
import { crewManagedSession } from "../../../features/crews/public/managed";
import { refuseCrewManagedSession, reportCrewManagedRefusal } from "./crewManagedGuard";
import type { useSessionLoading } from "./useSessionLoading";
import type { useTabActivation } from "../tabs/useTabActivation";
import type { useWorktreeRemoval } from "../projects/useWorktreeRemoval";

export interface HistorySessionDeleteDeps {
  sessions: {
    sessionsRef: MutableRefObject<Session[]>;
    setSessions: Dispatch<SetStateAction<Session[]>>;
    history: SessionSummary[];
    setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
    setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
    loadedSessionCache: MutableRefObject<Map<string, Session>>;
    sessionLoads: MutableRefObject<Map<string, Promise<Session | null>>>;
    lastPersisted: MutableRefObject<Map<string, string>>;
    pendingPersist: MutableRefObject<Map<string, Session>>;
    invalidateLoadedSession: ReturnType<typeof useSessionLoading>["invalidateLoadedSession"];
    refreshHistory: (cwd: string) => Promise<unknown>;
    sidebarCwd: string;
  };
  tabs: {
    tabsRef: MutableRefObject<WorkspaceTab[]>;
    activeTabIdRef: MutableRefObject<string>;
    dirtyFilesRef: MutableRefObject<Set<string>>;
    setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
    setDirtyFiles: Dispatch<SetStateAction<Set<string>>>;
    setComposerFocused: Dispatch<SetStateAction<boolean>>;
    activateTab: ReturnType<typeof useTabActivation>["activateTab"];
    tabWorkspace: (tab: WorkspaceTab, list: readonly Session[]) => string | null | undefined;
    tabWorktreeOf: (tab: WorkspaceTab) => string | null;
    tabCloseScope: "project";
  };
  removal: {
    removingSessionIds: MutableRefObject<Set<string>>;
    switchingWorktrees: MutableRefObject<Map<string, string>>;
    deleteConfirmationPending: MutableRefObject<boolean>;
    setSessionDeleteDialog: Dispatch<
      SetStateAction<
        | {
            title: string;
            unusedWorktree: string;
            resolve: (choice: SessionDeleteChoice) => void;
          }
        | undefined
      >
    >;
    stopSessionForRemoval: (
      sessionId: string,
      review?: { stopRunId?: string },
    ) => Promise<Session | undefined>;
    onRemoveWorktree: ReturnType<typeof useWorktreeRemoval>["onRemoveWorktree"];
  };
}

export function useHistorySessionDelete(deps: HistorySessionDeleteDeps) {
  const {
    sessionsRef,
    setSessions,
    history,
    setHistory,
    setStoredLinkedSessions,
    loadedSessionCache,
    sessionLoads,
    lastPersisted,
    pendingPersist,
    invalidateLoadedSession,
    refreshHistory,
    sidebarCwd,
  } = deps.sessions;
  const {
    tabsRef,
    activeTabIdRef,
    dirtyFilesRef,
    setTabs,
    setDirtyFiles,
    setComposerFocused,
    activateTab,
    tabWorkspace,
    tabWorktreeOf,
    tabCloseScope,
  } = deps.tabs;
  const {
    removingSessionIds,
    switchingWorktrees,
    deleteConfirmationPending: deleteConfirmationPendingRef,
    setSessionDeleteDialog,
    stopSessionForRemoval,
    onRemoveWorktree,
  } = deps.removal;

  // A confirmation left open by an unmounting dialog must not lock later deletes.
  useEffect(
    () => () => {
      deleteConfirmationPendingRef.current = false;
    },
    [deleteConfirmationPendingRef],
  );

  const onRemoveHistorySession = useCallback(
    async (
      sessionId: string,
      mode: "archive" | "delete",
      skipDeleteConfirm = false,
      // A bulk caller collects errors itself instead of one dialog each.
      onError?: (detail: string) => void,
      // A cross-project list row the current project's history does not hold.
      listed?: SessionSummary,
      reviewedRunId?: string,
    ): Promise<boolean> => {
      // Crew conversations are archived and deleted from Crews only.
      if (refuseCrewManagedSession(sessionId)) {
        onError?.(t("Open Crews to stop, archive or delete this conversation."));
        return false;
      }
      if (removingSessionIds.current.has(sessionId)) return false;
      if (switchingWorktrees.current.has(sessionId) || deleteConfirmationPendingRef.current) {
        const reason = switchingWorktrees.current.has(sessionId)
          ? t("This conversation's checkout is being switched.")
          : t("Another conversation delete is waiting for confirmation.");
        if (onError) onError(reason);
        else
          toast.show({
            tone: "warning",
            title:
              mode === "archive"
                ? t("Could not archive this conversation.")
                : t("Could not delete this conversation."),
            message: reason,
          });
        return false;
      }
      const open = sessionsRef.current.find((session) => session.id === sessionId);
      const summary = history.find((entry) => entry.id === sessionId) ?? listed;
      const seed = open ?? summary;
      const label = seed ? sessionDisplayTitle(seed.title, seed.harness) : "this session";
      removingSessionIds.current.add(sessionId);
      let deletionStatus: SessionDeletionStatus | undefined =
        mode === "delete"
          ? {
              sessionId,
              cwd: seed?.cwd ?? sidebarCwd,
              title: label,
              stage: "preparing",
              startedAt: Date.now(),
            }
          : undefined;
      const progress = (stage: SessionDeletionStage) => {
        if (!deletionStatus) return;
        deletionStatus = { ...deletionStatus, stage };
        setSessionDeletionStatus(deletionStatus);
      };
      progress("preparing");
      let deleteWorktreePath: string | undefined;
      let ownsDeleteConfirmation = false;
      // Provider/run cleanup that could not be confirmed (the delete still went ahead).
      const cleanup: { warning?: SessionRemovalWarning } = {};
      try {
        if (mode === "delete" && !skipDeleteConfirm) {
          deleteConfirmationPendingRef.current = true;
          ownsDeleteConfirmation = true;
          let unusedWorktree: string | undefined;
          if (seed?.worktreeCwd) {
            try {
              const { worktrees } = await listWorktrees(seed.cwd);
              const tree = worktrees.find(
                (entry) => pathKey(entry.path) === pathKey(seed.worktreeCwd!),
              );
              if (
                tree &&
                !tree.isMain &&
                !tree.locked &&
                tree.branch &&
                worktreeSessionIds(tree, sessionsRef.current).every((id) => id === sessionId)
              )
                unusedWorktree = tree.path;
            } catch {
              // A failed lookup must never offer filesystem cleanup.
            }
          }
          if (!unusedWorktree) {
            deleteConfirmationPendingRef.current = false;
            ownsDeleteConfirmation = false;
          } else {
            const choice = await new Promise<SessionDeleteChoice>((resolve) => {
              setSessionDeleteDialog({ title: label, unusedWorktree, resolve });
            });
            deleteConfirmationPendingRef.current = false;
            ownsDeleteConfirmation = false;
            if (!choice.confirmed) {
              removingSessionIds.current.delete(sessionId);
              return false;
            }
            if (choice.deleteWorktree) deleteWorktreePath = unusedWorktree;
          }
        }
        const remover = createSessionRemover({
          mode,
          onProgress: progress,
          onWarning: (warning) => {
            cleanup.warning ??= warning;
          },
          scope: tabCloseScope,
          worktreeOf: tabWorktreeOf,
          // The blank replacement stays in the tab's worktree, unless that
          // worktree is being deleted along with the session.
          worktreeFor: (removed) => {
            const tab = tabsRef.current.find((entry) => leafIds(entry.layout).includes(removed.id));
            const workspace = tab && tabWorkspace(tab, sessionsRef.current);
            if (
              !workspace ||
              isRemoteProjectPath(removed.cwd) ||
              sameProjectPath(workspace, removed.cwd) ||
              (deleteWorktreePath && sameProjectPath(workspace, deleteWorktreePath))
            )
              return undefined;
            const focus = worktreeFocus(removed.cwd);
            return {
              worktreeCwd: workspace,
              branch:
                (focus && sameProjectPath(focus.path, workspace) ? focus.branch : undefined) ??
                (removed.worktreeCwd && sameProjectPath(removed.worktreeCwd, workspace)
                  ? removed.branch
                  : undefined) ??
                undefined,
            };
          },
          replacement: {
            harness: seed?.harness ?? "cursor",
            cwd: seed?.cwd ?? sidebarCwd,
            model: seed?.model,
            runtimeMode: seed?.runtimeMode,
            modelSettings: open?.modelSettings,
          },
          workspace: {
            snapshot: () => ({
              tabs: tabsRef.current,
              sessions: sessionsRef.current,
              activeTabId: activeTabIdRef.current,
              dirtyFiles: dirtyFilesRef.current,
            }),
            apply: (change) => {
              if (change.type === "stopped") {
                const next = sessionsRef.current.map((session) =>
                  session.id === sessionId ? change.session : session,
                );
                sessionsRef.current = next;
                setSessions(next);
                return;
              }

              if (change.type === "orchestrationReleased") {
                const released = sessionsRef.current.map((session) =>
                  releaseOrchestrationWorker(session, change.leadId),
                );
                sessionsRef.current = released;
                setSessions(released);
                for (const [id, cached] of loadedSessionCache.current) {
                  if (releaseOrchestrationWorker(cached, change.leadId) !== cached)
                    invalidateLoadedSession(id);
                }
                // Pending reads may still carry the deleted lead's ownership.
                for (const id of sessionLoads.current.keys()) {
                  invalidateLoadedSession(id);
                }
                for (const [id, pending] of pendingPersist.current) {
                  pendingPersist.current.set(
                    id,
                    releaseOrchestrationWorker(pending, change.leadId),
                  );
                }
                const releaseSummary = (entry: SessionSummary) =>
                  entry.orchestrationLeadId === change.leadId
                    ? { ...entry, orchestrationLeadId: undefined }
                    : entry;
                setHistory((current) => current.map(releaseSummary));
                setStoredLinkedSessions((current) => current.map(releaseSummary));
                return;
              }

              const { removal } = change;
              invalidateLoadedSession(sessionId);
              lastPersisted.current.delete(sessionId);
              pendingPersist.current.delete(sessionId);
              const closingFiles = filesInWorkspaceTabs(removal.closedTabs);
              setDirtyFiles((current) => {
                const next = new Set(current);
                for (const file of closingFiles) next.delete(file.id);
                return next;
              });
              sessionsRef.current = removal.sessions;
              tabsRef.current = removal.tabs;
              setSessions(removal.sessions);
              setTabs(removal.tabs);
              if (removal.activeTabId !== activeTabIdRef.current) {
                activateTab(removal.activeTabId);
              }
              const activeTab = removal.tabs.find((tab) => tab.id === removal.activeTabId);
              setComposerFocused(
                removal.sessions.some((session) => session.id === activeTab?.focusedId),
              );
              if (change.mode === "archive") {
                const archived = summary ?? (change.session && summaryFromSession(change.session));
                if (archived) {
                  setHistory((current) =>
                    mergeHistorySummary(current, {
                      ...archived,
                      archived: true,
                    }),
                  );
                }
              } else {
                setHistory((current) => current.filter((entry) => entry.id !== sessionId));
                void refreshHistory(sidebarCwd);
              }
            },
          },
          confirm: async (closedTabs, removalMode) => {
            const files = filesInWorkspaceTabs(closedTabs);
            const unsaved = files.filter(
              (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
            );
            if (
              unsaved.length > 0 &&
              !(await confirmDiscardUnsaved({
                title:
                  removalMode === "archive"
                    ? t("Archive conversation with unsaved files?")
                    : t("Delete conversation with unsaved files?"),
                confirmLabel:
                  removalMode === "archive" ? t("Discard and archive") : t("Discard and delete"),
                files: unsaved,
              }))
            )
              return false;
            const terminals = files.filter((file) => file.terminal);
            if (terminals.length > 0 && !(await confirmCloseTerminals(terminals))) return false;
            if (reviewedRunId) return { stopRunId: reviewedRunId };
            // Bulk callers never stop work: a running conversation is refused and stays.
            const stopRunId = shownRun(remoteSessionFor(sessionId) ?? sessionId);
            if (!stopRunId || skipDeleteConfirm || onError) return true;
            const stop = await confirmStopForRemoval(label, removalMode);
            return stop && { stopRunId };
          },
          stop: stopSessionForRemoval,
        });
        const removed = await remover.remove(sessionId);
        let warningKind: SessionDeletionWarningKind | undefined = cleanup.warning?.kind;
        let warningDetail: string | undefined = cleanup.warning?.detail;
        if (removed && deleteWorktreePath && seed && cleanup.warning) {
          // A process may still run in that checkout: removing it would be unsafe.
          warningKind = "worktree-skipped";
          warningDetail = cleanup.warning.detail;
        } else if (removed && deleteWorktreePath && seed) {
          progress("worktree");
          try {
            await onRemoveWorktree(seed.cwd, deleteWorktreePath, false);
          } catch (error) {
            warningKind = "worktree-failed";
            warningDetail = errorText(error);
            toast.show({
              tone: "warning",
              title: t("The session was deleted. Its worktree was kept."),
              message: t("{p0}\n\nYou can manage it in Settings → Source Control → Worktrees.", {
                p0: warningDetail,
              }),
            });
          }
        }
        if (removed && deletionStatus) {
          deletionStatus = {
            ...deletionStatus,
            outcome: "deleted",
            warning: warningKind,
            error: warningDetail,
          };
          setSessionDeletionStatus(deletionStatus);
        }
        return removed;
      } catch (error) {
        // The Host refused: a crew runs this conversation. Not a failure worth a dialog.
        if (reportCrewManagedRefusal(error)) {
          if (deletionStatus) dismissSessionDeletionStatus(sessionId);
          deletionStatus = undefined;
          return false;
        }
        const detail = errorText(error);
        if (deletionStatus) {
          deletionStatus = { ...deletionStatus, outcome: "failed", error: detail };
          setSessionDeletionStatus(deletionStatus);
        }
        if (onError) {
          onError(detail);
          return false;
        }
        toast.show({
          tone: "danger",
          title:
            mode === "archive"
              ? t("Could not archive this conversation.")
              : t("Could not delete this conversation."),
          extra: createElement(ErrorDetails, { detail }),
        });
        return false;
      } finally {
        if (ownsDeleteConfirmation) deleteConfirmationPendingRef.current = false;
        if (deletionStatus && !deletionStatus.outcome) dismissSessionDeletionStatus(sessionId);
        removingSessionIds.current.delete(sessionId);
      }
    },
    [
      activateTab,
      history,
      invalidateLoadedSession,
      refreshHistory,
      sidebarCwd,
      stopSessionForRemoval,
      tabCloseScope,
      onRemoveWorktree,
    ],
  );

  const onDeleteWorktreeSessions = useCallback(
    async (sessionIds: readonly string[]): Promise<boolean> => {
      if (sessionIds.some((id) => runningForRemoval(id, sessionsRef.current))) {
        toast.show({ tone: "warning", message: t("Wait for the current run to finish.") });
        return false;
      }
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) {
          return false;
        }
      }
      return true;
    },
    [onRemoveHistorySession, sessionsRef],
  );

  const onDeleteHistorySession = useCallback(
    (sessionId: string, listed?: SessionSummary) =>
      onRemoveHistorySession(sessionId, "delete", false, undefined, listed),
    [onRemoveHistorySession],
  );

  const onDeleteHistorySessions = useCallback(
    async (sessionIds: readonly string[]) => {
      if (sessionIds.length === 0) return;
      if (sessionIds.some((sessionId) => crewManagedSession(sessionId))) {
        refuseCrewManagedSession(sessionIds.find((sessionId) => crewManagedSession(sessionId)));
        return;
      }
      const { deletable, running } = splitRunningSessions(
        sessionIds,
        new Set(sessionIds.filter((id) => runningForRemoval(id, sessionsRef.current))),
      );
      if (
        deletable.length > 0 &&
        !(await confirmSessionDelete({
          count: deletable.length,
          skippedRunning: running.length,
          title:
            deletable.length === 1
              ? history.find((entry) => entry.id === deletable[0])?.title
              : undefined,
        }))
      )
        return;
      await removeIdleSessions(
        deletable,
        sessionsRef,
        (id) => onRemoveHistorySession(id, "delete", true),
        running.length,
      );
    },
    [history, onRemoveHistorySession, sessionsRef],
  );

  const onDeleteHistorySessionNow = useCallback(
    async (
      sessionId: string,
      skipWorktreeConfirm = true,
      reviewedRunId?: string,
    ): Promise<boolean> => {
      const failures: string[] = [];
      const removed = await onRemoveHistorySession(
        sessionId,
        "delete",
        skipWorktreeConfirm,
        (detail) => failures.push(detail),
        undefined,
        reviewedRunId,
      );
      if (failures.length > 0) throw new Error(failures[0]);
      return removed;
    },
    [onRemoveHistorySession],
  );

  return {
    onRemoveHistorySession,
    onDeleteWorktreeSessions,
    onDeleteHistorySession,
    onDeleteHistorySessions,
    onDeleteHistorySessionNow,
  };
}
