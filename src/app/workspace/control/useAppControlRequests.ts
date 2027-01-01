import { errorText } from "../../../shared/lib/errors";
import { handleOwnerApprovalControl, type AppControlRequest } from "./ownerApprovalControl";
import { useEffect, useRef, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listenWindow, listenWindowAsync } from "../../../platform/tauri/listenWindow";
import {
  handleAgentApp,
  type AppSessionListing,
  type AppStartOutcome,
} from "../../../features/agent-app/model/agentApp";
import { getGroupLockView } from "../../../features/group-lock/model/groupLock";
import {
  activateRoomPrivacyProjection,
  deactivateRoomPrivacyProjection,
  failRoomPrivacyProjection,
  getRoomPrivacyStatus,
  queueRoomPrivacyProjection,
  requireRoomPrivacyAdmission,
} from "../../../features/group-lock/model/roomPrivacyProjection";
import { localReferenceForSession } from "../../../features/sessions/model/localSessionNavigation";
import { readInlineVisualScheme } from "../../../features/sessions/model/inlineVisualViewer";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import { getNote, loadNotes, NOTES_CHANGED_EVENT, upsertNote } from "../../../features/notes";
import { orchestrator } from "../../../features/orchestration/model/orchestration";
import { sameProjectPath } from "../../../features/projects/model/recents";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { localHostIdentity } from "../../../features/connections/model/localHostState";
import {
  remoteSessionActions,
  waitForRemoteSessionActions,
} from "../../../features/connections/model/remoteSessionActions";
import { getSession, listSessionsByProject } from "../../../features/sessions/data/sessionStore";
import {
  sessionDraftBlock,
  sessionWorkCwd,
  type Session,
} from "../../../features/sessions/model/session";
import { useHistorySourceRegistration } from "./useHistorySourceRegistration";
import {
  sessionsRef,
  subscribeSessionCommits,
} from "../../../features/sessions/model/sessionsStore";
import { listWorktrees } from "../../../features/source-control/model/worktrees";
import { createProjectWorktree } from "../../../features/source-control/model/remoteWorktrees";
import type { useQuickSessionLaunch } from "../bridges/useQuickSessionLaunch";
import type { QuickLaunchDelivery } from "../../model/quickLaunchSession";
import type { createVoiceWorkspaceActions } from "../bridges/useVoiceWorkspaceActions";
import { handleRoomWorkspaceAction, isRoomWorkspaceAction } from "./roomWorkspaceControl";
import {
  AppRequestRefusedError,
  AppRequestUnknownError,
  readRequestedChat,
  readStartedSession,
  sendAppRequest,
} from "./appRequest";
import { createRoomSession, isSubmittedRoomCreate } from "./roomSessionCreate";
import { readRoomSubmission, submitRoomSession } from "./roomSessionSubmit";
import { anyFolderLocked, hasOtherOwner, isChatLocked } from "./appAccess";
import { createChatWait } from "./chatWait";
import { findStartedChat } from "./startedChat";
import {
  retireVoiceGeneration,
  voiceGenerationStatus,
  voiceGenerationSource,
} from "../../../features/voice/model/voiceGenerationRetirement";
/** `bycoda app` answers that name chats, folders or worktrees of the project. */
const READ_ACTIONS = new Set([
  "sessions.list",
  "sessions.read",
  "sessions.wait",
  "folders.list",
  "worktrees.list",
]);

async function visibleDesktopProjectPage(
  input: Record<string, unknown>,
  environmentId: string,
  sourceThreadId?: string,
  sessionIsCurrent?: () => boolean,
) {
  const { buildMobileProjectDirectory } =
    await import("../../../features/projects/model/mobileProjectDirectory");
  if (sessionIsCurrent && !sessionIsCurrent())
    throw new Error("Project visibility is unavailable for this conversation.");
  const { offset = 0, limit = 30 } = input;
  if (
    Object.keys(input).some((key) => !["offset", "limit"].includes(key)) ||
    !Number.isSafeInteger(offset) ||
    Number(offset) < 0 ||
    !Number.isSafeInteger(limit) ||
    Number(limit) < 1 ||
    Number(limit) > 100
  )
    throw new Error("Invalid project directory pagination.");
  const directory = buildMobileProjectDirectory();
  const lock = getGroupLockView().lock;
  const projects = directory.projects.filter((project) => !isProjectLockedIn(lock, project.cwd));
  const start = Number(offset),
    count = Number(limit);
  return {
    environmentId,
    ...(sourceThreadId !== undefined ? { sourceThreadId } : {}),
    items: projects.slice(start, start + count).map(({ cwd, name }) => ({ cwd, name })),
    total: projects.length,
    nextOffset: start + count < projects.length ? start + count : null,
    coverage: "visible-desktop-projects",
  };
}

export interface AppControlRequestDeps {
  workspaceActions: ReturnType<typeof createVoiceWorkspaceActions>;
  launchQuickSessionRef: MutableRefObject<
    ReturnType<typeof useQuickSessionLaunch>["launchQuickSession"]
  >;
  /** Opens the chat's tab, or wakes it, so that its pane can send the first message. */
  openChatRef: MutableRefObject<
    (
      sessionId: string,
      options?: { isCurrent?: () => boolean; workspaceRequestId?: string },
    ) => Promise<boolean>
  >;
}
/** Listens for `bycoda-control-request` (app and conversation CLI relays) and answers over `control_reply`. */
export function useAppControlRequests({
  workspaceActions,
  launchQuickSessionRef,
  openChatRef,
}: AppControlRequestDeps): void {
  useHistorySourceRegistration();
  const appReceipts = useRef(new Map<string, { signature: string; promise: Promise<unknown> }>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to native bycoda-control-request events and owns window Room privacy projection lifecycle while mounted
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    // The Host lost the committed policy (it restarted) and a request waits for it.
    const stopRequalify = listenWindow("bycoda-privacy-requalify", queueRoomPrivacyProjection);
    void listenWindowAsync<AppControlRequest>("bycoda-control-request", ({ payload }) => {
      if (disposed) return;
      const receivedAt = Date.now();
      const handle = async () => {
        if (
          payload.namespace.startsWith("owner-approval") ||
          payload.namespace.startsWith("owner-secret")
        )
          return handleOwnerApprovalControl(
            payload,
            () => sessionsRef.current,
            () => disposed,
          );
        if (payload.namespace === "work-items") {
          if (
            ["mailMentions.read", "sessionMail.search", "sessionMail.read"].includes(payload.action)
          ) {
            const { readSessionMail } = await import("./sessionMailControl");
            return readSessionMail(payload.action, payload.input);
          }
          if (payload.action !== "workItems.read") throw new Error("Invalid work item request.");
          const { readWorkItemsForHost } = await import("./workItemControl");
          return readWorkItemsForHost(payload.input);
        }
        if (payload.namespace === "privacy-scope") {
          const purpose = payload.input?.purpose;
          if (
            payload.action !== "privacy.scope.snapshot" ||
            Object.keys(payload.input ?? {}).length !== 1 ||
            (purpose !== "transition" && purpose !== "admission")
          )
            throw new Error("Invalid privacy scope request.");
          const requireSettled = () => {
            if (purpose === "admission") requireRoomPrivacyAdmission();
          };
          requireSettled();
          const { readRoomPrivacyScope } =
            await import("../../../features/group-lock/model/roomPrivacyScope");
          requireSettled();
          const scope = readRoomPrivacyScope();
          requireSettled();
          return scope;
        }
        if (payload.namespace === "assistant-ui") {
          if (payload.action === "voice.generation.source") {
            if (
              !payload.threadId ||
              !payload.environmentId ||
              disposed ||
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Voice generation source authority unavailable.");
            const result = voiceGenerationSource(payload.input, {
              threadId: payload.threadId,
              environmentId: payload.environmentId,
            });
            if (
              disposed ||
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Voice generation source authority changed.");
            return result;
          }
          if (payload.action === "voice.generation.status") {
            if (
              !payload.threadId ||
              !payload.environmentId ||
              disposed ||
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Voice generation status authority unavailable.");
            const result = voiceGenerationStatus(payload.input, {
              threadId: payload.threadId,
              environmentId: payload.environmentId,
            });
            if (
              disposed ||
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Voice generation status authority changed.");
            return result;
          }
          if (payload.action === "voice.generation.retire") {
            if (
              !payload.threadId ||
              !payload.environmentId ||
              disposed ||
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Voice generation retirement authority unavailable.");
            const result = await retireVoiceGeneration(payload.input, {
              threadId: payload.threadId,
              environmentId: payload.environmentId,
            });
            if (
              disposed ||
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Voice generation retirement authority changed.");
            return result;
          }
          const privacy = getRoomPrivacyStatus();
          if (privacy.pending || privacy.error)
            throw new Error(
              privacy.error
                ? `Room privacy protection failed: ${privacy.error}`
                : "Room privacy protection is pending.",
            );
          if (!payload.threadId || !payload.environmentId)
            throw new Error("Assistant Room identity is unavailable.");
          const context = {
            environmentId: payload.environmentId,
            sourceThreadId: payload.threadId,
            valid: () => !disposed,
            authorize: (preflight?: boolean) =>
              invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
                ...(preflight ? { preflight: true } : {}),
              }),
          };
          if (payload.action === "organization.register") {
            const { registerDesktopProject } =
              await import("../../../features/projects/model/projectRegistrationControl");
            return registerDesktopProject(payload.input, context.authorize);
          }
          if (
            payload.action.startsWith("organization.") &&
            payload.projectId &&
            payload.targetProjectCwd
          ) {
            const { buildMobileProjectDirectory } =
              await import("../../../features/projects/model/mobileProjectDirectory");
            const target = payload.targetProjectCwd;
            const visible = () =>
              !disposed &&
              !isProjectLockedIn(getGroupLockView().lock, target) &&
              buildMobileProjectDirectory().projects.some((project) =>
                sameProjectPath(project.cwd, target),
              );
            if (!visible()) throw new Error("Target project is unavailable or private.");
            const { handleProjectOrganization } =
              await import("../../../features/projects/model/projectOrganizationControl");
            const input =
              payload.action === "organization.patch"
                ? (() => {
                    const { requestId, operationId, ...rest } = payload.input;
                    const resolved =
                      typeof requestId === "string" && requestId && operationId === undefined
                        ? requestId
                        : typeof operationId === "string" && operationId && requestId === undefined
                          ? operationId
                          : undefined;
                    if (!resolved) throw new Error("Invalid organization request identity.");
                    return { ...rest, operationId: resolved };
                  })()
                : payload.input;
            return handleProjectOrganization(
              {
                ...context,
                projectId: payload.projectId,
                projectCwd: target,
                workingCwd: target,
                valid: visible,
                ...(payload.action === "organization.patch"
                  ? { privacyRequestId: payload.id }
                  : {}),
              },
              payload.action,
              input,
            );
          }
          let targetContext:
            | { projectId: string; projectCwd: string; workingCwd: string; valid: () => boolean }
            | undefined;
          if (payload.projectId && payload.targetProjectCwd) {
            const { buildMobileProjectDirectory } =
              await import("../../../features/projects/model/mobileProjectDirectory");
            const target = payload.targetProjectCwd;
            const valid = () =>
              !disposed &&
              !getRoomPrivacyStatus().pending &&
              !getRoomPrivacyStatus().error &&
              !isProjectLockedIn(getGroupLockView().lock, target) &&
              buildMobileProjectDirectory().projects.some((project) =>
                sameProjectPath(project.cwd, target),
              );
            if (!valid()) throw new Error("Target project is unavailable or private.");
            targetContext = {
              projectId: payload.projectId,
              projectCwd: target,
              workingCwd: target,
              valid,
            };
          }
          if (payload.action === "inbox.room.scope") {
            const valid = () =>
              targetContext?.valid() ??
              (!payload.projectId &&
                !payload.targetProjectCwd &&
                !disposed &&
                !getRoomPrivacyStatus().pending &&
                !getRoomPrivacyStatus().error);
            if (
              Object.keys(payload.input).some((key) => key !== "revisionOnly") ||
              (payload.input.revisionOnly !== undefined && payload.input.revisionOnly !== true) ||
              !valid() ||
              !(await context.authorize())
            )
              throw new Error("Room Inbox scope authority unavailable.");
            const { readRoomInboxScope, readRoomInboxRevision } = await import("./roomInboxScope");
            const scope =
              payload.input.revisionOnly === true
                ? { revision: readRoomInboxRevision() }
                : await readRoomInboxScope();
            if (!valid() || !(await context.authorize()))
              throw new Error("Room Inbox scope authority changed.");
            return scope;
          }
          if (payload.action === "ui.tools.open" || payload.action === "ui.tools.status") {
            if (
              !targetContext ||
              !targetContext.valid() ||
              !(await context.authorize(payload.action === "ui.tools.open"))
            )
              throw new Error("Room browser authority unavailable.");
            const { requestToolsUi } = await import("../../../features/host-tools/toolsUiControl");
            const result = await requestToolsUi(
              {
                kind: "room",
                cwd: targetContext.projectCwd,
                threadId: payload.threadId,
                projectId: targetContext.projectId,
                environmentId: payload.environmentId,
                title: "Room",
                valid: targetContext.valid,
              },
              payload.action,
              payload.input,
            );
            if (!targetContext.valid() || !(await context.authorize()))
              throw new Error("Room browser authority changed.");
            return result;
          }
          // Opening can change the privacy projection, which waits for every other effect to end.
          // Its id lets it run inside this one. The target is not valid until it is done, so it is
          // checked afterwards and not here.
          const openForRoom = (id: string) =>
            openChatRef.current(id, {
              isCurrent: () => !disposed,
              workspaceRequestId: payload.id,
            });
          if (payload.action === "workspace.sessions.submit")
            return submitRoomSession(
              payload.input,
              targetContext,
              context.authorize,
              openForRoom,
              (sessionId, projectPath) =>
                workspaceActions.followCreated({
                  sessionId,
                  projectPath,
                  prompt: "",
                  environmentId: payload.environmentId,
                }),
            );
          if (payload.action === "workspace.sessions.submit.status")
            return readRoomSubmission(payload.input, targetContext, context.authorize);
          if (isSubmittedRoomCreate(payload.action, payload.input))
            return createRoomSession(
              payload.input,
              targetContext,
              context.authorize,
              workspaceActions,
              payload.id,
              openForRoom,
            );
          if (isRoomWorkspaceAction(payload.action))
            return handleRoomWorkspaceAction(
              payload.action,
              payload.input,
              targetContext,
              context.authorize,
              workspaceActions,
              payload.id,
            );
          if (payload.action.startsWith("preferences.")) {
            const { handleDesktopPreferences } =
              await import("../../../features/sessions/model/desktopPreferencesControl");
            return handleDesktopPreferences(
              { ...context, ...targetContext },
              payload.action,
              payload.input,
            );
          }
          if (payload.action.startsWith("providerManagement.")) {
            if (payload.action === "providerManagement.read") {
              const { readProviderManagement } =
                await import("../../../features/providers/model/providerManagementControl");
              return readProviderManagement({ ...context, ...targetContext }, payload.input);
            }
            const { handleProviderAccountControl } =
              await import("../../../features/providers/model/providerAccountControl");
            return handleProviderAccountControl(
              { ...context, ...targetContext },
              payload.action,
              payload.input,
            );
          }
          if (payload.action === "organization.read") {
            return visibleDesktopProjectPage(
              payload.input,
              context.environmentId,
              context.sourceThreadId,
            );
          }
          throw new Error(
            "This Assistant Room operation is not available without an explicit supported source.",
          );
        }
        if (payload.namespace === "control") {
          return orchestrator.handle(
            payload.sessionId,
            payload.requestId,
            payload.action,
            payload.input,
          );
        }
        const conversationRead =
          payload.namespace === "conversation-ui" &&
          (payload.action === "sessions.list" || payload.action === "sessions.read");
        if (payload.namespace === "conversation-ui" && !conversationRead) {
          const source = sessionsRef.current.find((session) => session.id === payload.sessionId);
          if (!source) throw new Error("Conversation is not open in this window.");
          if (isChatLocked(source)) throw new Error("Conversation project is locked.");
          if (payload.action === "organization.visibleProjects") {
            const { environmentId, projectCwd, sessionId, ...page } = payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              !sameProjectPath(source.cwd, projectCwd) ||
              localHostIdentity()?.environmentId !== environmentId
            )
              throw new Error("Project directory source identity mismatch.");
            if (
              !(await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }))
            )
              throw new Error("Project directory authority revoked.");
            return visibleDesktopProjectPage(page, environmentId, undefined, () => {
              const current = sessionsRef.current.find((session) => session.id === source.id);
              const privacy = getRoomPrivacyStatus();
              return (
                !disposed &&
                !privacy.pending &&
                !privacy.error &&
                localHostIdentity()?.environmentId === environmentId &&
                !!current &&
                !isRemoteProjectPath(current.cwd) &&
                sameProjectPath(current.cwd, projectCwd) &&
                !isChatLocked(current)
              );
            });
          }
          if (
            ["ui.background.apply", "ui.background.read", "ui.background.save"].includes(
              payload.action,
            )
          ) {
            const {
              applyConversationBackground,
              readConversationBackground,
              saveConversationBackground,
            } = await import("../../../features/settings/public/backgroundControl");
            const valid = () =>
              !disposed &&
              sessionsRef.current.some(
                (current) => current.id === source.id && current.cwd === source.cwd,
              ) &&
              !isProjectLockedIn(getGroupLockView().lock, source.cwd);
            const reply = await (
              payload.action === "ui.background.read"
                ? readConversationBackground
                : payload.action === "ui.background.save"
                  ? saveConversationBackground
                  : applyConversationBackground
            )(
              payload.input,
              source.cwd,
              async () =>
                valid() &&
                (await invoke<boolean>("control_desktop_authorize_effect", {
                  id: payload.id,
                  action: payload.action,
                })) &&
                valid(),
            );
            // The palette over that background: the Host draws visual previews with it.
            return payload.action === "ui.background.read"
              ? { ...reply, visualScheme: readInlineVisualScheme() }
              : reply;
          }
          if (
            [
              "ssh.workspace.catalog.read",
              "ssh.workspace.review",
              "ssh.workspace.approve",
              "ssh.workspace.status",
              "ssh.workspace.close.review",
              "ssh.workspace.close.approve",
            ].includes(payload.action)
          ) {
            const { actorId, environmentId, projectCwd, sessionId, ...request } = payload.input;
            if (
              typeof actorId !== "string" ||
              !actorId ||
              actorId.length > 200 ||
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("SSH workspace source identity mismatch");
            const valid = () => {
              const current = sessionsRef.current.find((session) => session.id === source.id);
              return (
                !!current &&
                !current.inboxAsk &&
                !current.orchestrationLeadId &&
                !orchestrator.run(current.id) &&
                sameProjectPath(current.cwd, source.cwd) &&
                sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current))
              );
            };
            if (!valid()) throw new Error("SSH workspace source is unavailable or private");
            const { handleSshMobileWorkspace } =
              await import("../../../features/connections/model/sshMobileWorkspaceControl");
            return handleSshMobileWorkspace(
              {
                actorId,
                environmentId,
                sourceSessionId: source.id,
                projectCwd: source.cwd,
                workingCwd: projectCwd,
                valid,
                authorize: async () => {
                  if (!valid()) return false;
                  try {
                    return (
                      (await invoke<boolean>("control_desktop_authorize_effect", {
                        id: payload.id,
                        action: payload.action,
                      })) && valid()
                    );
                  } catch {
                    return false;
                  }
                },
              },
              payload.action,
              request,
            );
          }
          if (
            [
              "worktrees.removal.review",
              "worktrees.removal.approve",
              "worktrees.removal.status",
            ].includes(payload.action)
          ) {
            const { environmentId, projectCwd, sessionId, ...request } = payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("Worktree removal source identity mismatch");
            const { handleWorktreeRemoval } =
              await import("../../../features/source-control/model/worktreeRemovalControl");
            return handleWorktreeRemoval(
              {
                environmentId,
                sourceSessionId: source.id,
                projectCwd: source.cwd,
                workingCwd: projectCwd,
                valid: () => {
                  const current = sessionsRef.current.find((session) => session.id === source.id);
                  return (
                    !!current &&
                    !current.inboxAsk &&
                    !current.orchestrationLeadId &&
                    !orchestrator.run(current.id) &&
                    sameProjectPath(current.cwd, source.cwd) &&
                    sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current))
                  );
                },
              },
              payload.action,
              request,
            );
          }
          if (
            [
              "historyImport.discover",
              "historyImport.commit",
              "historyImport.status",
              "historyImport.cancel",
            ].includes(payload.action)
          ) {
            const { environmentId, projectCwd, sessionId, ...request } = payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("History import source identity mismatch");
            const { handleHistoryImport } =
              await import("../../../features/sessions/import/historyImportControl");
            return handleHistoryImport(
              {
                environmentId,
                projectCwd,
                sourceSessionId: source.id,
                valid: () => {
                  const current = sessionsRef.current.find((session) => session.id === source.id);
                  return (
                    !!current &&
                    !current.inboxAsk &&
                    !current.orchestrationLeadId &&
                    !orchestrator.run(current.id) &&
                    sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current))
                  );
                },
              },
              payload.action,
              request,
            );
          }
          if (payload.action.startsWith("ptyMobile.")) {
            const { environmentId, projectCwd, sessionId, actorId, ...request } = payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              typeof actorId !== "string" ||
              !actorId ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("Mobile PTY source identity mismatch");
            const { handleMobilePty } =
              await import("../../../features/terminal/model/mobilePtyControl");
            return handleMobilePty(
              {
                environmentId,
                sourceSessionId: source.id,
                projectCwd: source.cwd,
                workingCwd: projectCwd,
                actorId,
                authorize: () =>
                  invoke<boolean>("control_desktop_authorize_effect", {
                    id: payload.id,
                    action: payload.action,
                  }),
                valid: () => {
                  const current = sessionsRef.current.find((session) => session.id === source.id);
                  return (
                    !!current &&
                    !current.inboxAsk &&
                    !current.orchestrationLeadId &&
                    !orchestrator.run(current.id) &&
                    sameProjectPath(current.cwd, source.cwd) &&
                    sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current))
                  );
                },
              },
              payload.action,
              request,
            );
          }
          if (
            [
              "preferences.read",
              "preferences.templateRead",
              "preferences.patch",
              "preferences.status",
            ].includes(payload.action)
          ) {
            const { environmentId, projectCwd, sessionId, ...request } = payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("Desktop preference source identity mismatch");
            const { handleDesktopPreferences } =
              await import("../../../features/sessions/model/desktopPreferencesControl");
            return handleDesktopPreferences(
              {
                environmentId,
                sourceSessionId: source.id,
                projectCwd: source.cwd,
                workingCwd: projectCwd,
                valid: () => {
                  const current = sessionsRef.current.find((session) => session.id === source.id);
                  return (
                    !!current &&
                    !current.inboxAsk &&
                    !current.orchestrationLeadId &&
                    !orchestrator.run(current.id) &&
                    sameProjectPath(current.cwd, source.cwd) &&
                    sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current))
                  );
                },
              },
              payload.action,
              request,
            );
          }
          if (
            [
              "providerManagement.read",
              "providerManagement.patch",
              "providerManagement.status",
              "providerManagement.quotaRefresh",
            ].includes(payload.action)
          ) {
            const { environmentId, projectCwd, sessionId, ...request } = payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("Provider management source identity mismatch");
            const { readProviderManagement } =
              await import("../../../features/providers/model/providerManagementControl");
            const context = {
              environmentId,
              sourceSessionId: source.id,
              projectCwd: source.cwd,
              workingCwd: projectCwd,
              valid: () => {
                const current = sessionsRef.current.find((session) => session.id === source.id);
                return (
                  !!current &&
                  !current.inboxAsk &&
                  !current.orchestrationLeadId &&
                  !orchestrator.run(current.id) &&
                  sameProjectPath(current.cwd, source.cwd) &&
                  sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                  !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                  !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current))
                );
              },
            };
            if (payload.action === "providerManagement.read")
              return readProviderManagement(context, request);
            const { handleProviderAccountControl } =
              await import("../../../features/providers/model/providerAccountControl");
            return handleProviderAccountControl(context, payload.action, request);
          }
          if (payload.action === "organization.register") {
            const { environmentId, projectCwd, sessionId, ...input } = payload.input;
            const authorized = async () =>
              !disposed &&
              typeof environmentId === "string" &&
              typeof projectCwd === "string" &&
              sessionId === source.id &&
              !source.cwd.startsWith("remote://") &&
              sessionsRef.current.some(
                (current) =>
                  current.id === source.id &&
                  sameProjectPath(current.cwd, source.cwd) &&
                  sameProjectPath(sessionWorkCwd(current), projectCwd),
              ) &&
              !isProjectLockedIn(getGroupLockView().lock, source.cwd) &&
              (await invoke<boolean>("control_desktop_authorize_effect", {
                id: payload.id,
                action: payload.action,
              }));
            const { registerDesktopProject } =
              await import("../../../features/projects/model/projectRegistrationControl");
            return registerDesktopProject(input, authorized);
          }
          if (
            ["organization.read", "organization.patch", "organization.status"].includes(
              payload.action,
            )
          ) {
            const { environmentId, projectCwd, sessionId, targetProjectCwd, ...request } =
              payload.input;
            if (
              typeof environmentId !== "string" ||
              typeof projectCwd !== "string" ||
              sessionId !== source.id ||
              source.cwd.startsWith("remote://") ||
              !sameProjectPath(sessionWorkCwd(source), projectCwd)
            )
              throw new Error("Organization source identity mismatch");
            let effectiveProjectCwd = source.cwd;
            let effectiveWorkingCwd = projectCwd;
            let targetVisible = () => true;
            if (targetProjectCwd !== undefined) {
              if (
                typeof targetProjectCwd !== "string" ||
                !targetProjectCwd ||
                targetProjectCwd.startsWith("remote://")
              )
                throw new Error("Invalid organization target project");
              const { buildMobileProjectDirectory } =
                await import("../../../features/projects/model/mobileProjectDirectory");
              targetVisible = () =>
                !isProjectLockedIn(getGroupLockView().lock, targetProjectCwd) &&
                buildMobileProjectDirectory().projects.some((project) =>
                  sameProjectPath(project.cwd, targetProjectCwd),
                );
              if (!targetVisible()) throw new Error("Target project is unavailable or private");
              effectiveProjectCwd = targetProjectCwd;
              effectiveWorkingCwd = targetProjectCwd;
            }
            const { handleProjectOrganization } =
              await import("../../../features/projects/model/projectOrganizationControl");
            return handleProjectOrganization(
              {
                environmentId,
                sourceSessionId: source.id,
                projectCwd: effectiveProjectCwd,
                workingCwd: effectiveWorkingCwd,
                valid: () => {
                  const current = sessionsRef.current.find((session) => session.id === source.id);
                  return (
                    !disposed &&
                    !!current &&
                    !current.inboxAsk &&
                    !current.orchestrationLeadId &&
                    !orchestrator.run(current.id) &&
                    sameProjectPath(current.cwd, source.cwd) &&
                    sameProjectPath(sessionWorkCwd(current), projectCwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, current.cwd) &&
                    !isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(current)) &&
                    targetVisible()
                  );
                },
              },
              payload.action,
              request,
            );
          }
          if (
            payload.action.startsWith("ui.workspace.") ||
            payload.action === "terminals.create" ||
            payload.action === "terminals.interrupt" ||
            payload.action === "terminals.close"
          ) {
            const { requestAppUi } = await import("../../model/appUiControl");
            return requestAppUi(
              {
                cwd: source.cwd,
                sessionId: source.id,
                title: source.title,
                deadline: receivedAt + (payload.action === "terminals.close" ? 110000 : 12000),
              },
              payload.action,
              payload.input,
            );
          }
          const { requestToolsUi } = await import("../../../features/host-tools/toolsUiControl");
          if (
            (payload.action === "ui.tools.open" || payload.action === "ui.tools.status") &&
            !(await invoke<boolean>("control_desktop_authorize_effect", {
              id: payload.id,
              action: payload.action,
            }))
          )
            throw new Error("Conversation tools authority is unavailable.");
          const current = sessionsRef.current.find((session) => session.id === source.id);
          if (!current || current.cwd !== source.cwd || isChatLocked(current))
            throw new Error("Conversation tools source changed.");
          return requestToolsUi(
            { cwd: source.cwd, sessionId: source.id, title: source.title },
            payload.action,
            payload.input,
          );
        }
        if (payload.namespace !== "app" && !conversationRead)
          throw new Error("Unknown CLI namespace");
        const source = sessionsRef.current.find((session) => session.id === payload.sessionId);
        if (!source || source.inboxAsk || source.orchestrationLeadId || orchestrator.run(source.id))
          throw new Error("This session cannot use the bycoda app CLI");
        // The source can move to another folder while it waits, so its current copy counts too.
        const sourceLocked = () => {
          const current = sessionsRef.current.find((session) => session.id === source.id);
          return isChatLocked(source) || (!!current && isChatLocked(current));
        };
        const requireUnlocked = (...folders: (string | undefined)[]) => {
          if (sourceLocked() || anyFolderLocked(...folders))
            throw new Error("Conversation project is locked.");
        };
        // Notes and models belong to no project.
        const inProject = /^(sessions|worktrees|folders)\./.test(payload.action);
        if (inProject) requireUnlocked();
        const key = `${source.id}:${payload.requestId}`;
        const signature = JSON.stringify([payload.action, payload.input]);
        const previous = appReceipts.current.get(key);
        if (previous) {
          if (previous.signature !== signature)
            throw new Error("Request ID was already used with different input");
          return previous.promise;
        }
        const usable = (target: Session) =>
          !target.orchestrationLeadId &&
          sameProjectPath(target.cwd, source.cwd) &&
          !sourceLocked() &&
          !isChatLocked(target);
        /** Sends a message to another chat of this project, or saves its draft, at most once. */
        const request = async (id: string, text: string, requestId: string, draft: boolean) => {
          const session =
            sessionsRef.current.find((entry) => entry.id === id) ?? (await getSession(id));
          const reachable = (target: Session) => usable(target) && !orchestrator.run(id);
          if (!session || !reachable(session))
            throw new Error("Session is unavailable in this project");
          // The tab can move, or its group can be locked, while this waits.
          const allowed = () =>
            !disposed && reachable(sessionsRef.current.find((entry) => entry.id === id) ?? session);
          return sendAppRequest({
            session,
            requestId,
            text,
            draft,
            agentText: true,
            // Only for a new message: one that the Host already took keeps its answer.
            allows: (host) => reachable(host) && !hasOtherOwner(host),
            open: (chatId) => openChatRef.current(chatId, { isCurrent: allowed }),
            admit: async () => {
              if (!allowed()) throw new Error("Session is unavailable in this project");
            },
          });
        };
        const answer = handleAgentApp(source, payload.requestId, payload.action, payload.input, {
          start: async (launch, id, placement) => {
            const folders = [launch.cwd, launch.worktreeCwd];
            const local = !isRemoteProjectPath(launch.cwd);
            const existing = await readRequestedChat(id);
            requireUnlocked(...folders);
            if (existing) {
              const first = existing.blocks.find((block) => block.role === "user");
              // Its first message left the conversation, so nothing says it was this one.
              if (!first) throw new AppRequestUnknownError();
              if (first.text !== launch.prompt || (!launch.draft && !!first.draft))
                throw new Error("Request ID was already used for another session launch");
              return first.draft ? "draft" : "sent";
            }
            const requireAllowed = () => {
              if (disposed) throw new Error("This window closed.");
              requireUnlocked(...folders);
            };
            const canOpen = () => !disposed && !sourceLocked() && !anyFolderLocked(...folders);
            // A connected computer's Host gives no record here, so its result stays unknown.
            let outcome: AppStartOutcome = "unknown";
            const deliver = async (session: Session) => {
              const sent = await sendAppRequest({
                session,
                requestId: id,
                text: launch.prompt,
                draft: !!launch.draft,
                agentText: true,
                // The launch opened its tab. After an earlier attempt it can be asleep.
                open: async (chatId) =>
                  (await waitForRemoteSessionActions(chatId)) ||
                  openChatRef.current(chatId, { isCurrent: canOpen }),
                // A recorded request keeps its answer. No other chat's message may get it as a
                // follow-up.
                allows: (chat) => {
                  const first = chat.blocks.find((block) => block.role === "user");
                  return (
                    usable(chat) && !hasOtherOwner(chat) && (!first || first.text === launch.prompt)
                  );
                },
                admit: async () => requireAllowed(),
              });
              outcome = sent.draft ? "draft" : "sent";
            };
            const delivery: QuickLaunchDelivery = {
              agentText: true,
              requireAllowed,
              ...(local ? { deliver } : {}),
            };
            try {
              await launchQuickSessionRef.current(launch, id, placement, delivery);
            } catch (error) {
              if (!(error instanceof AppRequestUnknownError)) throw error;
            }
            return outcome;
          },
          sessionReference: async (id) => {
            const target = sessionsRef.current.find((session) => session.id === id) ?? { id };
            // Unsaved tabs and unavailable owner routes stay listed without an invented link.
            return localReferenceForSession(target).catch(() => null);
          },
          sessions: async (cwd): Promise<AppSessionListing[]> => {
            const stored = await listSessionsByProject(cwd);
            const byId = new Map<string, AppSessionListing>();
            for (const session of stored) {
              if (session.orchestrationLeadId || anyFolderLocked(session.cwd, session.worktreeCwd))
                continue;
              byId.set(session.id, {
                id: session.id,
                title: session.title,
                harness: session.harness,
                model: session.model,
                busy: false,
                hasDraft: !!session.draft,
                lastActivityAt: session.lastActivityAt,
                updatedAt: session.updatedAt,
              });
            }
            for (const session of sessionsRef.current) {
              if (
                session.orchestrationLeadId ||
                !sameProjectPath(session.cwd, cwd) ||
                isChatLocked(session)
              )
                continue;
              byId.set(session.id, {
                id: session.id,
                title: session.title,
                harness: session.harness,
                model: session.model,
                busy: !!session.busy,
                hasDraft: !!sessionDraftBlock(session),
                lastActivityAt: byId.get(session.id)?.lastActivityAt,
                updatedAt: byId.get(session.id)?.updatedAt,
              });
            }
            return [...byId.values()];
          },
          waitReader: (id, turnId) => {
            let wait: { key: string; read: ReturnType<typeof createChatWait> } | undefined;
            return async (last) => {
              const target =
                sessionsRef.current.find((session) => session.id === id) ?? (await getSession(id));
              if (!target || !usable(target)) return null;
              if (remoteSessionActions(id)) return target;
              const chat = await findStartedChat(target);
              if (!chat) return target;
              const key = JSON.stringify(chat);
              if (wait?.key !== key) wait = { key, read: createChatWait(chat, turnId) };
              const host = await wait.read(last);
              return usable(host) ? host : null;
            };
          },
          session: async (id) => {
            const target =
              sessionsRef.current.find((session) => session.id === id) ?? (await getSession(id));
            if (!target || !usable(target)) return null;
            // Only a pane keeps the app's copy current. Without one, the Host's copy is read.
            if (remoteSessionActions(id)) return target;
            const host = await readStartedSession(target);
            if (!host) return target;
            return usable(host.session)
              ? { ...host.session, busy: host.status === "running" }
              : null;
          },
          subscribeSession: (id, listener) =>
            subscribeSessionCommits((previous, next) => {
              // Only this session's record identity matters; streamed text commits still re-read it.
              if (previous.find((s) => s.id === id) !== next.find((s) => s.id === id)) listener();
            }),
          send: async (id, prompt, requestId) => {
            const sent = await request(id, prompt, requestId, false);
            return { alreadySubmitted: sent.alreadyRecorded };
          },
          draft: async (id, prompt, requestId) => {
            const saved = await request(id, prompt, requestId, true);
            return { alreadySaved: saved.alreadyRecorded, draft: saved.draft };
          },
          worktrees: (cwd) => listWorktrees(cwd),
          createWorktree: async (cwd, branch, base, existing) => {
            requireUnlocked(cwd);
            return createProjectWorktree(cwd, branch, base, existing);
          },
          notes: () => loadNotes(true),
          note: (id) => getNote(id),
          saveNote: async (note) => {
            const saved = await upsertNote(note);
            window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
            return saved;
          },
        });
        // A group can be locked while this waits. Then neither the answer nor an error may name
        // anything in it. An unknown outcome names nothing and must stay unknown.
        const promise = answer.then(
          (result) => {
            if (inProject && READ_ACTIONS.has(payload.action)) requireUnlocked();
            return result;
          },
          (error: unknown) => {
            if (inProject && !(error instanceof AppRequestUnknownError)) requireUnlocked();
            throw error;
          },
        );
        appReceipts.current.set(key, { signature, promise });
        const forget = () => {
          if (appReceipts.current.get(key)?.promise === promise) appReceipts.current.delete(key);
        };
        // A retry asks the Host again, with the same request.
        void promise.then((result) => {
          if ((result as { outcome?: unknown } | undefined)?.outcome === "unknown") forget();
        }, forget);
        if (appReceipts.current.size > 256) {
          const first = appReceipts.current.keys().next().value;
          if (first) appReceipts.current.delete(first);
        }
        return promise;
      };
      void handle()
        .then(
          (result) =>
            invoke("control_reply", {
              id: payload.id,
              response: { ok: true, result },
            }),
          (error: unknown) =>
            invoke("control_reply", {
              id: payload.id,
              response: {
                ok: false,
                error: errorText(error),
              },
              ...(error instanceof AppRequestRefusedError ? { noEffect: true } : {}),
            }),
        )
        .catch(console.error);
    }).then(
      (release) => {
        if (disposed) release();
        else {
          unlisten = release;
          activateRoomPrivacyProjection();
        }
      },
      (error: unknown) => {
        if (!disposed) {
          console.warn(
            "[bycoda] window listener for bycoda-control-request was not registered",
            error,
          );
          failRoomPrivacyProjection(error);
        }
      },
    );
    return () => {
      disposed = true;
      stopRequalify();
      deactivateRoomPrivacyProjection();
      unlisten?.();
    };
  }, [workspaceActions, launchQuickSessionRef, openChatRef]);
}
