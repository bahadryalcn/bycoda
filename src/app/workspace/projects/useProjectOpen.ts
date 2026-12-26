import {
  withRoomPrivacyMutation,
  type PrivacyMutationToken,
} from "../../../features/group-lock/model/roomPrivacyProjection";
import {
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { setSessions } from "../../../features/sessions/model/sessionsStore";
import type { Session } from "../../../features/sessions/model/session";
import type { WorkspaceTab } from "../../../features/workspace/model/layout";
import {
  loadRecents,
  looksLikeProject,
  newProjectPaths,
  normalizeProjectPath,
  rememberProject,
  rememberProjectInMutation,
} from "../../../features/projects/model/recents";
import { remoteProjectFor } from "../../../features/connections/model/remoteProjects";
import { knownRemoteMachine } from "../../../features/connections/model/connections";
import {
  autoNameOnConflict,
  type AutoNamedProject,
} from "../../../features/projects/model/projectNames";
import {
  planProjectOpenRun,
  type ProjectOpenStep,
} from "../../../features/projects/model/projectOpenRun";
import { OPEN_PROJECT_PATH_EVENT } from "../../../features/projects/model/contributeFlow";
import { pickFolders } from "../../../platform/tauri/fs";
import {
  pickFolderOnMachine,
  type MachineFolderTarget,
} from "../../../features/connections/model/machineFolderPick";
import { addProjectToMachine } from "../../../features/connections/model/addProjectToMachine";
import { openSyncedProjectRemotely } from "../../../features/sync/model/syncRemoteProjects";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import type { TabActivation } from "../tabs/useTabActivation";

export interface ProjectOpenDeps {
  readProjectReturnMemory: () => Parameters<typeof planProjectOpenRun>[0]["memory"];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  sessionsRef: { current: Session[] };
  activeTabIdRef: MutableRefObject<string>;
  setSearchViewOpen: Dispatch<SetStateAction<boolean>>;
  setInboxViewOpen: Dispatch<SetStateAction<boolean>>;
  setNotesViewOpen: Dispatch<SetStateAction<boolean>>;
  setAutomationsViewOpen: Dispatch<SetStateAction<boolean>>;
  setServersViewOpen?: Dispatch<SetStateAction<boolean>>;
  onCwdChange: (sessionId: string, cwd: string, token?: PrivacyMutationToken) => void;
  setSessions: typeof setSessions;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  insertBeside: TabActivation["insertBeside"];
  setProjectCwd: Dispatch<SetStateAction<string>>;
  activateTab: TabActivation["activateTab"];
  setActiveTabId: (id: string) => void;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  setRecents: Dispatch<SetStateAction<Awaited<ReturnType<typeof rememberProject>>>>;
  workspaceNavigation: { cancel: () => void; selectProject: (path: string) => void };
}

/** Opening folders as projects: the open run, selecting a project, picking folders, and synced projects. */
export function useProjectOpen({
  readProjectReturnMemory,
  tabsRef,
  sessionsRef,
  activeTabIdRef,
  setSearchViewOpen,
  setInboxViewOpen,
  setNotesViewOpen,
  setAutomationsViewOpen,
  setServersViewOpen,
  onCwdChange,
  setSessions,
  setTabs,
  insertBeside,
  setProjectCwd,
  activateTab,
  setActiveTabId,
  setComposerFocused,
  setRecents,
  workspaceNavigation,
}: ProjectOpenDeps) {
  /**
   * Open a run of folders from one snapshot, committed in a single transition.
   *
   * Planning per folder from refs would read state React has not rendered yet,
   * so the whole run is planned first and applied here in selection order.
   */
  const [nameConflicts, setNameConflicts] = useState<AutoNamedProject[]>([]);
  /**
   * Projects the user just added under a name the rail already shows. Each one
   * gets a unique name at once, so closing the dialog leaves no two rows alike,
   * and is then offered for renaming.
   */
  const promptAddedProjectNames = useCallback((before: readonly string[]) => {
    const added = newProjectPaths(
      before,
      loadRecents().map((item) => item.path),
    );
    const found = added.flatMap((path) => {
      const remote = remoteProjectFor(path);
      const machine = remote ? knownRemoteMachine(remote.environmentId) : undefined;
      const named = autoNameOnConflict(path, machine?.name);
      return named ? [named] : [];
    });
    if (found.length > 0) setNameConflicts((prev) => [...prev, ...found]);
  }, []);

  const openProjects = useCallback(
    (paths: readonly string[], token?: PrivacyMutationToken) => {
      const knownBefore = loadRecents().map((item) => item.path);
      const steps = planProjectOpenRun({
        memory: readProjectReturnMemory(),
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        activeTabId: activeTabIdRef.current,
        paths,
      });
      const last = steps[steps.length - 1];
      if (!last) return Promise.resolve();

      // After the early return, not before it. `pickFolders` hands back an
      // empty list when the picker is dismissed, and every path failing
      // `looksLikeProject` comes out the same way — so closing these first
      // meant cancelling a folder picker shut whatever the user had open.
      // Nothing below opens a project without also leaving one of these views.
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setServersViewOpen?.(false);

      // At most one folder can take the blank session, and it keeps the
      // retargeting rules `onCwdChange` already owns.
      const blank = steps.find(
        (step): step is Extract<ProjectOpenStep, { action: "reuse-blank" }> =>
          step.action === "reuse-blank",
      );
      if (blank) {
        if (token) onCwdChange(blank.sessionId, blank.path, token);
        else onCwdChange(blank.sessionId, blank.path);
      }

      const created = steps.filter(
        (step): step is Extract<ProjectOpenStep, { action: "create" }> => step.action === "create",
      );
      if (created.length > 0) {
        setSessions((prev) => [...prev, ...created.map((step) => step.session)]);
        // Each tab sits beside the one before it in the run, so the folders keep
        // their selection order.
        setTabs((prev) =>
          created.reduce(
            (tabs, step) => insertBeside(tabs, step.tab, step.besideTabId, step.path),
            prev,
          ),
        );
      }

      // The folder chosen last ends up focused.
      switch (last.action) {
        case "create":
          setProjectCwd(last.path);
          setActiveTabId(last.tab.id);
          setComposerFocused(true);
          break;
        case "activate":
          setProjectCwd(last.path);
          activateTab(last.tabId, last.paneId, "project");
          break;
        case "keep":
          setProjectCwd(last.path);
          break;
        case "reuse-blank":
          // `onCwdChange` already moved to it.
          break;
      }
      // Every project opened is remembered, the one chosen last most recently.
      const pending: Promise<void>[] = [];
      for (const step of steps) {
        if (token) setRecents(rememberProjectInMutation(step.path, token));
        else pending.push(rememberProject(step.path).then(setRecents));
      }
      return Promise.all(pending).then(() => {
        promptAddedProjectNames(knownBefore);
      });
    },
    [activateTab, insertBeside, onCwdChange, promptAddedProjectNames, readProjectReturnMemory],
  );

  const onSelectProject = useCallback(
    (path: string, workspaceRequestId?: string) => {
      workspaceNavigation.cancel();
      if (workspaceRequestId) {
        return withRoomPrivacyMutation(async (token) => {
          await openProjects([path], token);
          workspaceNavigation.selectProject(path);
        }, workspaceRequestId);
      }
      void openProjects([path]).catch((error: unknown) =>
        console.error("Could not remember project", error),
      );
      workspaceNavigation.selectProject(path);
    },
    [openProjects, workspaceNavigation.cancel, workspaceNavigation.selectProject],
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to window project-open events from clones and OS drops while the workspace is mounted.
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown; paths?: unknown }>).detail;
      if (Array.isArray(detail?.paths)) {
        const paths = detail.paths.filter(
          (entry): entry is string => typeof entry === "string" && !!entry,
        );
        if (paths.length > 0) {
          workspaceNavigation.cancel();
          void openProjects(paths).catch((error: unknown) =>
            console.error("Could not open dropped projects", error),
          );
        }
        return;
      }
      const path = detail?.path;
      if (typeof path === "string" && path) onSelectProject(path);
    };
    window.addEventListener(OPEN_PROJECT_PATH_EVENT, open);
    return () => window.removeEventListener(OPEN_PROJECT_PATH_EVENT, open);
  }, [onSelectProject, openProjects, workspaceNavigation]);

  const pickProject = useCallback(async () => {
    // Several folders can be taken at once; each opens as its own project, and
    // the last one selected ends up focused.
    const picked = await pickFolders();
    await openProjects(picked);
    // The home folder and drive roots are not projects, so they were not opened.
    return picked.map(normalizeProjectPath).filter(looksLikeProject);
  }, [openProjects]);

  /**
   * Pick a folder on one chosen machine and put it on the rail without opening it.
   * Resolves its verified path (a local path, or the registered remote project key),
   * or undefined when cancelled so the caller keeps its current view and draft.
   */
  const pickProjectOnMachine = useCallback(
    async (
      target: MachineFolderTarget,
      sourceCwd?: string,
      sessionId?: string,
    ): Promise<string | undefined> => {
      const knownBefore = loadRecents().map((item) => item.path);
      // A project being added to another machine can be cloned there or located.
      const path = sourceCwd
        ? await addProjectToMachine(target, sourceCwd, sessionId)
        : await pickFolderOnMachine(target);
      if (!path) return undefined;
      setRecents(await rememberProject(path));
      promptAddedProjectNames(knownBefore);
      return path;
    },
    [promptAddedProjectNames, setRecents],
  );

  const openSyncedProject = useCallback(
    async (projectId: string, name: string) => {
      // Opening it remotely puts it on the rail before it is selected.
      const knownBefore = loadRecents().map((item) => item.path);
      const remote = await openSyncedProjectRemotely(projectId);
      if (remote.status === "opened") {
        promptAddedProjectNames(knownBefore);
        onSelectProject(remote.key);
      }
      // Its machine is saved here but did not answer: the row stays and can be
      // clicked again. With no such machine there is nothing to open.
      else if (remote.status === "failed") {
        console.warn("[sync] could not open", name, remote.error);
        toast.show({ tone: "danger", message: t("Could not open the folder.") });
      }
    },
    [onSelectProject, promptAddedProjectNames],
  );

  return {
    nameConflicts,
    setNameConflicts,
    promptAddedProjectNames,
    openProjects,
    onSelectProject,
    pickProject,
    pickProjectOnMachine,
    openSyncedProject,
  };
}
