import { errorText } from "../../../shared/lib/errors";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { getGroupLockView } from "../../../features/group-lock/public/projectLock";
import {
  withRoomPrivacyMutation,
  type PrivacyMutationToken,
} from "../../../features/group-lock/model/roomPrivacyProjection";
import {
  createElement,
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { setSessions } from "../../../features/sessions/model/sessionsStore";
import type { Session } from "../../../features/sessions/model/session";
import {
  looksLikeProject,
  isRemoteProjectPath,
  loadRecents,
  type RecentProject,
} from "../../../features/projects/model/recents";
import { remoteSessionFor } from "../../../features/connections/model/connections";
import {
  claudeImportTarget,
  buildImportedSession,
  type ClaudeImportTarget,
} from "../../../features/sessions/model/claudeSessionImport";
import {
  listDir,
  pickCodeWorkspaceFile,
  readTextFile,
  type ClaudeSessionSummary,
} from "../../../platform/tauri/fs";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import {
  OPEN_CODE_WORKSPACE_EVENT,
  parseCodeWorkspace,
} from "../../../features/projects/model/codeWorkspace";
import {
  importableWorkspaceFolders,
  importWorkspaceGroup,
} from "../../../features/projects/model/projectGroups";
import { saveWorkspaceProjectNames } from "../../../features/workspace/model/tabGroups";
import { bindHarnessSession, stopHarnessSession } from "../../../integrations/harness";
import {
  loadSessionFolders,
  placeSessionInFolder,
  saveSessionFolders,
  type SessionFolderTarget,
} from "../../../features/sessions/model/sessionFolders";

export interface ProjectImportDeps {
  openProjects: (paths: readonly string[], token?: PrivacyMutationToken) => Promise<void>;
  refreshHistory: (cwd: string) => Promise<unknown>;
  sidebarCwdRef: { current: string };
  setRecents: Dispatch<SetStateAction<RecentProject[]>>;
  sessionsRef: { current: Session[] };
  turnGen: { current: Map<string, number> };
  setSessions: typeof setSessions;
}

/** Importing folders and conversations: VS Code workspaces, Claude sessions, and session folders. */
export function useProjectImport({
  openProjects,
  refreshHistory,
  sidebarCwdRef,
  setRecents,
  sessionsRef,
  turnGen,
  setSessions,
}: ProjectImportDeps) {
  /**
   * Open the folders of a VS Code workspace file as projects, collected in the
   * workspace for that file. Only projects that are not filed anywhere yet join it; locked and
   * hidden groups and their projects stay as they are.
   */
  const openCodeWorkspace = useCallback(async () => {
    const title = t("Open VS Code workspace");
    const file = await pickCodeWorkspaceFile();
    if (!file) return;
    try {
      const workspace = parseCodeWorkspace(await readTextFile(file), file);
      const present = await Promise.all(
        workspace.folders.map((folder) =>
          listDir(folder).then(
            () => true,
            () => false,
          ),
        ),
      );
      const found = workspace.folders.filter((_, index) => present[index]);
      const skipped = [
        ...workspace.folders.filter((_, index) => !present[index]),
        ...workspace.unsupported,
      ];
      if (found.length === 0) {
        toast.show({
          tone: "danger",
          title,
          message:
            skipped.length > 0
              ? t("None of the workspace's folders could be opened:\n\n{p0}", {
                  p0: skipped.join("\n"),
                })
              : t("The workspace has no folders."),
        });
        return;
      }
      const opened = await withRoomPrivacyMutation(async (token) => {
        const importable = () =>
          importableWorkspaceFolders(workspace.name, file, found, getGroupLockView().lock);
        const open = importable();
        if (open.length === 0) return false;
        saveWorkspaceProjectNames(open, workspace.folderNames);
        await openProjects(open, token);
        // Missing folders join later when the workspace is synchronized. The lock is read again
        // because a group can be locked while the projects open.
        if (importable().length === 0) return false;
        if (!importWorkspaceGroup(workspace.name, file, found, getGroupLockView().lock))
          throw new Error(t("Could not save project group membership."));
        return true;
      });
      if (!opened) {
        // The same text for every protected case, so it names no locked or hidden group.
        toast.show({
          tone: "danger",
          title,
          message: t(
            "This workspace could not be opened. Check your locked and hidden groups, then try again.",
          ),
        });
        return;
      }
      if (skipped.length > 0) {
        toast.show({
          tone: "warning",
          title,
          message: t("These folders could not be opened and were skipped:\n\n{p0}", {
            p0: skipped.join("\n"),
          }),
        });
      }
    } catch (error) {
      toast.show({
        tone: "danger",
        title,
        extra: createElement(ErrorDetails, { detail: errorText(error) }),
      });
    }
  }, [openProjects]);

  useEffect(() => {
    const open = () => void openCodeWorkspace();
    window.addEventListener(OPEN_CODE_WORKSPACE_EVENT, open);
    return () => window.removeEventListener(OPEN_CODE_WORKSPACE_EVENT, open);
  }, [openCodeWorkspace]);

  const [resumePickerFor, setResumePickerFor] = useState<ClaudeImportTarget | null>(null);

  /**
   * Load a conversation Claude Code recorded into the thread the command was
   * run from, and bind it so the next turn continues that conversation rather
   * than starting a new one.
   */
  const importClaudeConversation = useCallback(
    async (target: ClaudeImportTarget, summary: ClaudeSessionSummary) => {
      // Each step below is a round trip the thread can change across, so the
      // target is rechecked at every one rather than once at the start. The
      // picker has already closed by now, so the composer is live throughout.
      const stillTarget = () =>
        claudeImportTarget(sessionsRef.current, target, turnGen.current.get(target.sessionId) ?? 0);
      if (!stillTarget()) return;
      const transcript = await readTextFile(summary.path).catch(async (error: unknown) => {
        if (stillTarget())
          toast.show({
            tone: "danger",
            title: t("Resume a Claude Code conversation"),
            message: t("Could not read the conversation. Open Resume again to retry.\n\n{p0}", {
              p0: errorText(error),
            }),
          });
        return null;
      });
      if (transcript === null) return;
      if (!stillTarget()) return;

      // A child that is already running ignores the new binding: `ensureLive`
      // hands back the existing one before the resume state is read, so the
      // next turn would carry on the old conversation. Stopping it first makes
      // that turn spawn with `--resume`; the resume state itself survives.
      await stopHarnessSession("claude", target.sessionId).catch(() => undefined);
      if (!stillTarget()) return;

      setSessions((current) =>
        current.map((session) =>
          session.id === target.sessionId
            ? buildImportedSession({
                base: session,
                transcript,
                providerSessionId: summary.id,
                providerAccountId: session.providerAccountId,
              })
            : session,
        ),
      );
      bindHarnessSession(
        "claude",
        target.sessionId,
        summary.id,
        // Claude only resumes when the bound directory matches the one the
        // next turn runs in — which is the directory these conversations were
        // listed for, the checkout rather than the project root.
        target.cwd,
        target.providerAccountId,
      );
    },
    [turnGen, sessionsRef, setSessions],
  );

  const onPlaceSessionInFolder = useCallback(
    async (sessionId: string, target: SessionFolderTarget) => {
      const source = sessionsRef.current.find((session) => session.id === sessionId);
      if (!source || !looksLikeProject(source.cwd)) return;
      const folders = loadSessionFolders(source.cwd);
      if (target.kind === "existing" && !folders.some((folder) => folder.id === target.folderId)) {
        return;
      }
      saveSessionFolders(
        source.cwd,
        placeSessionInFolder(
          folders,
          isRemoteProjectPath(source.cwd) ? (remoteSessionFor(sessionId) ?? sessionId) : sessionId,
          target,
        ),
      );
    },
    [sessionsRef],
  );

  // Imported sessions add projects to the rail and rows to the open project.
  const onSessionsImported = useCallback(() => {
    setRecents(loadRecents());
    void refreshHistory(sidebarCwdRef.current);
  }, [refreshHistory, sidebarCwdRef, setRecents]);

  return {
    openCodeWorkspace,
    resumePickerFor,
    setResumePickerFor,
    importClaudeConversation,
    onPlaceSessionInFolder,
    onSessionsImported,
  };
}
