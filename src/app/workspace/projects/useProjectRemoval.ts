import { withRoomPrivacyMutation } from "../../../features/group-lock/model/roomPrivacyProjection";
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { setSessions } from "../../../features/sessions/model/sessionsStore";
import { newDefaultSession, type Session } from "../../../features/sessions/model/session";
import {
  isFilesystemTab,
  newTab,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import {
  archiveProject,
  looksLikeProject,
  normalizeProjectPath,
  rememberProject,
  sameProjectPath,
  type RecentProject,
} from "../../../features/projects/model/recents";
import { forgetProjectLocation } from "../../../features/projects/model/projectLocation";
import { loadProjectSidebarTab } from "../../../features/settings/model/projectSidebarTab";
import type { SidebarTabId } from "../../../features/settings/model/appearance";
import { t } from "../../../shared/i18n";
import { removeProjectData } from "../../../features/projects/model/projectData";
import { ProjectRemovalCancelled } from "../../../features/projects/model/projectRemovalCancelled";
import { purgeProject } from "../../../features/sync/model/syncProjectRemoval";
import { filterTabsForProject } from "../../../features/workspace/model/workspaceTabGroups";
import { cancelHarnessTurn, forgetHarnessSession } from "../../../integrations/harness";
import { sessionChildHarnesses } from "../../../features/sessions/model/handoff";
import type { ProjectTerminalDockState } from "../terminal/useProjectTerminalDockState";
import { confirmDiscardUnsaved } from "../helpers/appHelpers";
import { whenLocalHostIndexed } from "../../../features/connections/public/localHost";
import { hasRunningHostSession } from "./runningHostSessions";

export interface ProjectRemovalRefs {
  sessionsRef: { current: Session[] };
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  projectCwdRef: MutableRefObject<string>;
  dirtyFilesRef: MutableRefObject<Set<string>>;
  removingSessionIds: MutableRefObject<Set<string>>;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  sessionLoads: MutableRefObject<Map<string, Promise<Session | null>>>;
  pendingPersist: MutableRefObject<Map<string, Session>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  turnGen: MutableRefObject<Map<string, number>>;
}

export interface ProjectRemovalDeps {
  refs: ProjectRemovalRefs;
  activeTabId: string;
  invalidateLoadedSession: (sessionId: string) => void;
  onSelectProject: (path: string) => void;
  setRecents: Dispatch<SetStateAction<RecentProject[]>>;
  setSidebarTabSelection: Dispatch<SetStateAction<{ project: string; tab: SidebarTabId }>>;
  setSessions: typeof setSessions;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  setActiveTabId: (id: string) => void;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  setDirtyFiles: Dispatch<SetStateAction<Set<string>>>;
  setProjectTerminals: ProjectTerminalDockState["setProjectTerminals"];
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
}

/** Removing a project from the rail (archive or purge data) and restoring it. */
export function useProjectRemoval({
  refs,
  activeTabId,
  invalidateLoadedSession,
  onSelectProject,
  setRecents,
  setSidebarTabSelection,
  setSessions,
  setTabs,
  setActiveTabId,
  setProjectCwd,
  setDirtyFiles,
  setProjectTerminals,
  setComposerFocused,
}: ProjectRemovalDeps) {
  const {
    sessionsRef,
    tabsRef,
    activeTabIdRef,
    projectCwdRef,
    dirtyFilesRef,
    removingSessionIds,
    loadedSessionCache,
    sessionLoads,
    pendingPersist,
    lastPersisted,
    turnGen,
  } = refs;

  const onRemoveProject = useCallback(
    async (path: string, options: { purgeData: boolean }) => {
      const normalized = normalizeProjectPath(path);
      if (options.purgeData) await whenLocalHostIndexed(path);
      const confirmedDirtyIds = new Set<string>();
      let dataRemoved = !options.purgeData;
      while (true) {
        // Include queued workspace updates, including tabs opened while a native
        // confirmation was pending. Only the current project may be removed.
        flushSync(() =>
          setTabs((previous) => {
            tabsRef.current = previous;
            return previous;
          }),
        );
        const unsaved = filterTabsForProject(tabsRef.current, sessionsRef.current, normalized)
          .flatMap((tab) => [
            ...tab.editorPanes.flatMap((pane) => pane.files),
            ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
          ])
          .filter(
            (file) =>
              isFilesystemTab(file) &&
              dirtyFilesRef.current.has(file.id) &&
              !confirmedDirtyIds.has(file.id),
          );
        if (unsaved.length > 0) {
          if (
            !(await confirmDiscardUnsaved({
              title: t("Close tabs with unsaved files?"),
              confirmLabel: t("Discard and close"),
              files: unsaved,
            }))
          ) {
            // Bulk/group callers must stop, rather than marking this project
            // removed and proceeding with the rest of their selection.
            throw new ProjectRemovalCancelled(t("Cancelled"));
          }
          for (const file of unsaved) confirmedDirtyIds.add(file.id);
          // A newly opened or newly dirty buffer needs its own decision.
          continue;
        }
        if (dataRemoved) break;
        const projectSessions = sessionsRef.current.filter((session) =>
          sameProjectPath(session.cwd, normalized),
        );
        if (
          projectSessions.some(
            (session) => session.busy || removingSessionIds.current.has(session.id),
          ) ||
          hasRunningHostSession((cwd) => sameProjectPath(cwd, normalized))
        ) {
          throw new Error(
            t(
              "Selection changed or a project is working. Close this dialog and review your selection.",
            ),
          );
        }
        // Keep the project visible on storage failure and prevent autosave from
        // recreating a session while its persisted data is being removed.
        for (const session of projectSessions) removingSessionIds.current.add(session.id);
        try {
          await removeProjectData(normalized);
        } finally {
          for (const session of projectSessions) removingSessionIds.current.delete(session.id);
        }
        dataRemoved = true;
        // Storage deletion also yielded. Earlier approval must not cover edits
        // made during that wait, including edits to an already dirty file.
        confirmedDirtyIds.clear();
      }
      const wasCurrent = sameProjectPath(projectCwdRef.current, normalized);
      const remaining = await withRoomPrivacyMutation(() =>
        options.purgeData ? purgeProject(normalized) : archiveProject(normalized),
      );
      if (options.purgeData) {
        forgetProjectLocation(normalized);
        setSidebarTabSelection((current) =>
          sameProjectPath(current.project, normalized)
            ? { project: "~", tab: loadProjectSidebarTab("~") }
            : current,
        );
      }
      setRecents(remaining);

      const tabs = tabsRef.current;
      const sessions = sessionsRef.current;
      const projectTabs = filterTabsForProject(tabs, sessions, normalized);
      const projectTabIds = new Set(projectTabs.map((tab) => tab.id));
      const projectSessions = sessions.filter((session) =>
        sameProjectPath(session.cwd, normalized),
      );
      const projectSessionIds = new Set(projectSessions.map((session) => session.id));

      if (options.purgeData) {
        const cachedOrLoading = new Set([
          ...loadedSessionCache.current.keys(),
          ...sessionLoads.current.keys(),
        ]);
        for (const sessionId of cachedOrLoading) {
          invalidateLoadedSession(sessionId);
        }
        for (const session of projectSessions) {
          pendingPersist.current.delete(session.id);
          if (session.busy) {
            turnGen.current.set(session.id, (turnGen.current.get(session.id) ?? 0) + 1);
            for (const id of sessionChildHarnesses(session)) {
              cancelHarnessTurn(id, session.id).catch((error) => {
                console.warn("Could not stop the turn of a removed project", error);
              });
            }
          }
          for (const id of sessionChildHarnesses(session)) {
            void forgetHarnessSession(id, session.id);
          }
          lastPersisted.current.delete(session.id);
        }
      } else {
        for (const session of projectSessions) {
          if (session.busy) continue;
          pendingPersist.current.delete(session.id);
          for (const id of sessionChildHarnesses(session)) {
            void forgetHarnessSession(id, session.id);
          }
        }
      }

      let nextTabs = tabs.filter((tab) => !projectTabIds.has(tab.id));
      let nextSessions = sessions.filter((session) => {
        if (!projectSessionIds.has(session.id)) return true;
        return !options.purgeData && session.busy;
      });
      let nextActiveTabId = activeTabIdRef.current;

      if (nextTabs.length === 0) {
        const fallback = nextSessions[0];
        const session = newDefaultSession("~", fallback?.runtimeMode);
        const tab = newTab(session.id);
        nextSessions = [...nextSessions, session];
        nextTabs = [tab];
        nextActiveTabId = tab.id;
      } else if (projectTabIds.has(nextActiveTabId)) {
        nextActiveTabId = nextTabs[0]?.id ?? nextActiveTabId;
      }

      sessionsRef.current = nextSessions;
      tabsRef.current = nextTabs;
      activeTabIdRef.current = nextActiveTabId;
      setSessions(nextSessions);
      setTabs(nextTabs);
      if (nextActiveTabId !== activeTabId) {
        setActiveTabId(nextActiveTabId);
      }
      setDirtyFiles((prev) => {
        const updated = new Set(prev);
        for (const tab of projectTabs) {
          for (const file of [
            ...tab.editorPanes.flatMap((pane) => pane.files),
            ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
          ]) {
            updated.delete(file.id);
          }
        }
        return updated;
      });
      setProjectTerminals((prev) =>
        prev.filter((dock) => !sameProjectPath(dock.projectPath, normalized)),
      );

      if (wasCurrent) {
        const next = remaining.find((item) => looksLikeProject(item.path));
        if (next) {
          onSelectProject(next.path);
          setProjectCwd(next.path);
        } else {
          setProjectCwd("~");
          setComposerFocused(true);
        }
      }
    },
    [activeTabId, invalidateLoadedSession, onSelectProject],
  );

  const onRestoreProject = useCallback(
    async (path: string) => {
      setRecents(await rememberProject(path));
      onSelectProject(path);
    },
    [onSelectProject, setRecents],
  );

  return { onRemoveProject, onRestoreProject };
}
