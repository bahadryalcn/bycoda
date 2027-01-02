import { isAssistantServiceAction } from "../conversation/conversation-tools";
import { callAssistantService } from "./assistant-service-tools";
import { reviewCallAddresses } from "./assistant-address-review";
import {
  assistantModelPoolSource,
  callModelPoolTool,
  isModelPoolConversationTool,
} from "../conversation/conversation-model-pool-source";
import { createHash } from "node:crypto";
import {
  projectVoiceDeviceAction,
  voiceExternalMcpAction,
  voiceSocialAccountless,
} from "../../src/shared/model/voiceToolScope";
import { callRoomDevice, roomDeviceAuthority } from "../assistant/room/assistant-room-devices";
import { callThreadExternalMcp } from "../conversation/conversation-thread-mcp-tools";
import { sessionConversationPage } from "../../src/features/agent-app/model/sessionConversation";
import { conversationSessionPage } from "../../src/shared/model/conversationSessionPage";
import {
  createRoomManagementDispatcher,
  hasRoomProjectCapture,
  roomAccountResult,
  roomManagementDiscovery,
} from "../assistant/management/assistant-management-dispatch";
import { agentSessionRows } from "../sessions/agent-session-rows";
import { roomToolSelfCheck } from "../assistant/management/assistant-tool-self-check";
import { workspaceOperationJson } from "../assistant/native/assistant-workspace-owner";
import { verifyWorkspaceReceipt } from "../assistant/native/assistant-workspace-receipt";
import { describeWorkspaceTransfer } from "../assistant/native/assistant-workspace-transfer";
import { isAssistantObservationAction } from "../assistant/observations/assistant-observation-tools";
import { isRoomBrowserAction } from "../assistant/room/assistant-room-browser";
import { isRoomDevServerAction } from "../assistant/room/assistant-room-dev-servers";
import {
  callRoomAppRead,
  isRoomAppRead,
  listHostDevices,
} from "../assistant/room/assistant-room-app-reads";
import { isRoomFileAction, isRoomFileWrite } from "../assistant/room/assistant-room-files";
import { assertAgentDevicesEnabled } from "../devices/device-agent-access";
import { isRoomFolderAction } from "../assistant/folders/assistant-folder-schemas";
import { isGlobalFolderFileWrite } from "../assistant/folders/assistant-folder-tools";
import { isRoomInboxAction } from "../assistant/room/assistant-room-inbox";
import { isRoomNotebookAction } from "../assistant/room/assistant-room-notebook";
import { callRoomPrWatch, isRoomPrWatchAction } from "../assistant/room/assistant-room-pr-watch";
import {
  callRoomSessionFollow,
  isRoomSessionFollowAction,
} from "../assistant/room/assistant-room-follow";
import {
  organizationForAssistant,
  validateRoomOrganization,
} from "../assistant/room/assistant-room-organization";
import {
  isRoomSessionAction,
  validateRoomSessionAction,
} from "../assistant/room/assistant-room-session";
import {
  isRoomTerminalAction,
  isRoomTerminalWrite,
} from "../assistant/room/assistant-room-terminals";
import {
  isRoomWorkspaceAction,
  validateRoomWorkspaceAction,
} from "../assistant/room/assistant-room-workspace";
import { isGlobalRuntimeRead } from "../conversation/conversation-management-runtime";
import {
  isAttachmentRead,
  isHostWideRuntimeRead,
} from "../conversation/conversation-runtime-read-tools";
import { isDesktopControlConversationTool } from "../conversation/conversation-desktop-control-tools";
import {
  isManagementAction,
  managementPage,
  pageDesktopManagementSnapshot,
  type GlobalManagementPrincipal,
} from "../conversation/conversation-management-tools";
import { type PreviewPresentation } from "../conversation/conversation-preview";
import { threadCrewAction } from "../conversation/conversation-thread-crew-tools";
import { THREAD_WORK_ACTIONS } from "../conversation/conversation-thread-work-tools";
import type { ConversationTool } from "../conversation/conversation-tools";
import { runtimeLogToolQuery } from "../execution/runtime-log-tools";
import {
  callLiveStreamConversationTool,
  isLiveStreamConversationTool,
  requestLiveStreamStreamApproval,
} from "../live-stream/tools";
import { hostInbox } from "../notes/host-inbox";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { remainingVoiceCallBudgetMs, runWithVoiceCallBudget } from "../voice/voice-call-budget";
import { VoiceToolError } from "../voice/voice-tool-error";
import { prepareVoiceToolDispatch } from "../voice/voice-tools";
import type { createAssistantRoomRuntime } from "./assistant-room";
import type { ServerBindings } from "./bindings";
import {
  assistantRoomMutationAllowed,
  preEffectError,
} from "../assistant/management/assistant-permissions";
type Ports = Pick<
  ReturnType<typeof createAssistantRoomRuntime>,
  "roomRemote" | "executeRoomSocialSend" | "executeRoomObservation" | "roomInbox"
>;
export function registerRoomManagement(
  dependencies: Pick<
    ServerBindings,
    | "connections"
    | "desktopControl"
    | "desktopHelper"
    | "engine"
    | "conversationDesktop"
    | "liveStream"
    | "conversationDesktopControl"
    | "roomResourceReceipts"
    | "social"
    | "assistantPorts"
    | "assistant"
    | "featureMeta"
    | "visibilityAdmission"
    | "withNativeObservationScope"
    | "nativeObservationGeneration"
    | "nativeVoiceLeases"
    | "retireNativeVoiceGenerations"
    | "nativeAdmissionOwner"
    | "observationJournal"
    | "observationHostPages"
    | "observationNativePages"
    | "observationProjectPages"
    | "observationPages"
    | "withNativeSessionScope"
    | "withRoomProjectScope"
    | "roomVisibleProject"
    | "executeAccountSocial"
    | "roomNotebook"
    | "conversationAccess"
    | "runtimeLogAccess"
    | "socialTransport"
    | "refreshLogSources"
    | "runtimeLogs"
    | "conversationManagementRuntime"
    | "globalServerManagement"
    | "globalAssistantManagement"
    | "roomBrowser"
    | "roomTerminals"
    | "roomFiles"
    | "roomDevServers"
    | "conversationProject"
    | "deviceHost"
    | "devicePreviews"
    | "logMonitors"
    | "roomSessions"
    | "assistantWorkspaceOwner"
    | "roomWorkspace"
    | "workspaceTransferSource"
    | "projectSessionList"
    | "featureSession"
    | "localSessionReference"
    | "conversationThreadCrews"
    | "conversationThreadWork"
    | "conversationManagement"
    | "conversationWorkspace"
    | "roomProjectNotes"
    | "tasks"
    | "epics"
    | "automations"
    | "mcpHub"
    | "conversationRuntimeReads"
  >,
  ports: Ports,
) {
  const dispatch = createRoomManagementDispatcher({
    environmentId: dependencies.engine.store.environmentId,
    thread: (id) => dependencies.assistant.threadBinding(id),
    visibleProject: dependencies.roomVisibleProject,
    execute: async (call, admission) => {
      const authorized = async () => {
        if (admission.signal?.aborted || !(await admission.authorized())) return false;
        if (!assistantRoomMutationAllowed(await dependencies.assistant.profile(), call))
          return false;
        const thread = await dependencies.assistant.threadBinding(call.threadId);
        return (
          !!thread &&
          thread.id === call.threadId &&
          (!thread.projectId || thread.projectId === call.projectId)
        );
      };
      const value = await dependencies.engine.store.db.withAuthorization(authorized, async () => {
        if (call.family === "conversation" && isAssistantServiceAction(call.action)) {
          if (!call.projectId)
            return callAssistantService(dependencies, call, admission, authorized);
          return dependencies.withRoomProjectScope(call, authorized, (valid, source) =>
            callAssistantService(
              dependencies,
              call,
              admission,
              async () => valid() && (await authorized()) && valid(),
              source.projectCwd,
            ),
          );
        }
        await reviewCallAddresses(dependencies, call, {
          authorized,
          signal: admission.signal,
          ownerText: admission.unattended?.ownerText,
        });
        if (
          call.family === "conversation" &&
          ["remote.grants.list", "remote.call", "remote.result"].includes(call.action)
        ) {
          if (
            call.projectId ||
            (await dependencies.assistant.globalRoomBinding())?.id !== call.threadId
          )
            throw preEffectError("Remote operations require the original Global Room.");
          return ports.roomRemote.call(
            call.action,
            call.input,
            { threadId: call.threadId, environmentId: dependencies.engine.store.environmentId },
            call.requestId,
            authorized,
          );
        }
        if (
          call.family === "conversation" &&
          ["social.send.propose", "social.send.status"].includes(call.action)
        )
          return ports.executeRoomSocialSend(call, admission, authorized);
        if (call.family === "conversation" && isAssistantObservationAction(call.action))
          return ports.executeRoomObservation(call, admission, authorized);
        if (
          call.family === "social" &&
          !call.projectId &&
          !call.accountId &&
          call.action === "accounts.list"
        ) {
          const result = await dependencies.social.listAssistantAccountsWithProof(
            call.threadId,
            admission.deviceHash,
            call.input,
          );
          return roomAccountResult(result.value, result.accounts);
        }
        if (
          call.family === "social" &&
          !call.projectId &&
          !call.accountId &&
          voiceSocialAccountless(call.action)
        )
          return roomAccountResult(
            await dependencies.social.callRoomOwnerTool(
              call.threadId,
              call.action,
              call.input,
              call.requestId,
              authorized,
            ),
            [],
          );
        if (call.family === "social" && !call.projectId && call.accountId)
          return dependencies.executeAccountSocial(
            { ...call, accountId: call.accountId },
            admission.deviceHash,
            authorized,
            true,
          );
        if (call.family === "conversation" && isRoomNotebookAction(call.action))
          return dependencies.roomNotebook.call(
            call.action,
            call.input,
            {
              kind: "assistant-thread",
              threadId: call.threadId,
              environmentId: dependencies.engine.store.environmentId,
            },
            authorized,
            call.requestId,
          );
        if (call.family !== "conversation") {
          if (call.projectId && call.family === "social")
            throw preEffectError(
              "Project Room social disclosure requires explicit combined account and project authority.",
            );
          if (!call.projectId) throw preEffectError("Choose a visible project for this Room tool.");
          const delegated = await prepareVoiceToolDispatch(call, {
            authorized,
            environmentId: dependencies.engine.store.environmentId,
            deviceHash: admission.deviceHash,
            threadIdentity: (id) => dependencies.assistant.threadBinding(id),
            sessionIdentity: async () => {
              throw new Error("Room tools do not borrow sessions.");
            },
            issuers: {
              conversation: dependencies.conversationAccess,
              social: dependencies.social,
              "runtime-logs": dependencies.runtimeLogAccess,
            },
          });
          try {
            if (call.family === "social") {
              const principal = await dependencies.social.principalForToken(delegated.token);
              if (!principal) throw new Error("Room social authority unavailable.");
              const socialAuthorized = dependencies.social.authorization(delegated.token);
              const socialCheck =
                typeof socialAuthorized === "function" ? socialAuthorized : socialAuthorized.check;
              return await dependencies.engine.store.db.withAuthorization(
                {
                  check: async () => (await authorized()) && (await socialCheck()),
                  prepare: async () => {
                    const prepared =
                      typeof socialAuthorized === "function"
                        ? socialAuthorized
                        : await socialAuthorized.prepare();
                    return async () => (await authorized()) && (await prepared());
                  },
                },
                () =>
                  dependencies.socialTransport.rpc(
                    principal,
                    "social.tools.call",
                    delegated.params,
                  ),
              );
            }
            const principal = await dependencies.runtimeLogAccess.principalForToken(
              delegated.token,
            );
            if (!principal) throw new Error("Room log authority unavailable.");
            await dependencies.refreshLogSources();
            const query = runtimeLogToolQuery(call.action, call.input, principal);
            return await dependencies.withRoomProjectScope(call, authorized, async () => {
              const result =
                call.action === "sources" || call.action === "runtimeLogs.sources"
                  ? dependencies.runtimeLogs.sources(query)
                  : dependencies.runtimeLogs.read(query);
              if (!(await dependencies.runtimeLogAccess.principalForToken(delegated.token)))
                throw new Error("Room log authority revoked.");
              return result;
            });
          } finally {
            delegated.release();
          }
        }
        if (call.family === "conversation" && isHostWideRuntimeRead(call.action)) {
          // A project thread only adds provenance; the read itself is Host-wide.
          if (call.projectId)
            return dependencies.withRoomProjectScope(call, authorized, () =>
              dependencies.conversationRuntimeReads.hostRead(call.action, call.input, authorized),
            );
          return dependencies.conversationRuntimeReads.hostRead(
            call.action,
            call.input,
            authorized,
          );
        }
        if (!call.projectId) {
          const principal: GlobalManagementPrincipal = {
            kind: "assistant-thread",
            threadId: call.threadId,
            environmentId: dependencies.engine.store.environmentId,
          };
          if (isRoomInboxAction(call.action))
            return ports.roomInbox.call(
              call.action,
              call.input,
              {
                environmentId: principal.environmentId,
                threadId: call.threadId,
                deviceHash: admission.deviceHash,
              },
              call.requestId,
              authorized,
            );
          if (call.action === "inbox.providers.status") return roomInboxProviderStatus();
          if (call.action === "inbox.list") {
            const directory = (await dependencies.conversationDesktop.callAssistantThread(
              "organization.read",
              { offset: 0, limit: 100 },
              principal,
              authorized,
              { signal: AbortSignal.timeout(15_000) },
            )) as { items?: { cwd?: string }[]; nextOffset?: number | null };
            if (!Array.isArray(directory.items))
              throw new Error("Room Inbox project visibility is unavailable.");
            const paths = new Set(directory.items.map((item) => item.cwd));
            const projects = (await dependencies.engine.store.projects()).filter((project) =>
              paths.has(project.cwd),
            );
            const [tasks, epics, automations] = await Promise.all([
              dependencies.tasks.list(),
              dependencies.epics.list(),
              dependencies.automations.list(),
            ]);
            const items = [];
            let scannedProjects = 0;
            const budgetMs = Math.min(15_000, remainingVoiceCallBudgetMs() ?? 15_000);
            const startedAt = monotonicNow();
            for (const project of projects.slice(0, 8)) {
              const remaining = budgetMs - elapsedSince(startedAt);
              if (remaining <= 0) break;
              try {
                const projectItems = await runWithVoiceCallBudget(
                  () =>
                    dependencies.withRoomProjectScope(
                      { ...call, projectId: project.id },
                      authorized,
                      async () =>
                        hostInbox(
                          {
                            sessions: (await dependencies.projectSessionList(project.id)).list,
                            tasks,
                            epics,
                            automations,
                            threads: [],
                          },
                          project.id,
                        ).items,
                    ),
                  remaining,
                );
                items.push(...projectItems);
                scannedProjects++;
              } catch (error) {
                if (!(error instanceof VoiceToolError) || error.code !== "DESKTOP_RELAY_TIMEOUT")
                  throw error;
                break;
              }
            }
            items.sort((a, b) => b.updatedAt - a.updatedAt);
            return {
              ...managementPage(items, call.input),
              scope: "host-attention",
              socialIncluded: false,
              externalProviderInboxAvailable: false,
              coverage: {
                scannedProjects,
                partial: scannedProjects < projects.length || directory.nextOffset != null,
              },
            };
          }
          if (isLiveStreamConversationTool(call.action))
            return await callLiveStreamConversationTool(
              dependencies.liveStream,
              call.action,
              call.input,
              authorized,
              (operation, current) =>
                requestLiveStreamStreamApproval(
                  dependencies.conversationDesktop,
                  undefined,
                  principal,
                  operation,
                  current,
                ),
              principal,
            );
          if (isRoomFileAction(call.action) || isRoomFolderAction(call.action))
            return dependencies.roomFiles.folders.call(
              call.action,
              isGlobalFolderFileWrite(call.action)
                ? { ...call.input, requestId: call.requestId }
                : call.input,
              principal,
              authorized,
            );
          if (call.action === "devices.list") {
            await assertAgentDevicesEnabled(dependencies.engine.store);
            return listHostDevices(dependencies.deviceHost, call.input, authorized);
          }
          if (isDesktopControlConversationTool(call.action))
            return dependencies.conversationDesktopControl.call(
              call.action,
              call.input,
              principal,
              undefined,
              authorized,
            );
          if (isGlobalRuntimeRead(call.action))
            return dependencies.conversationManagementRuntime.call(
              call.action as import("../conversation/conversation-management-runtime").RuntimeManagementAction,
              call.input,
              principal,
              authorized,
            );
          if (isModelPoolConversationTool(call.action))
            return callModelPoolTool(
              call.action,
              call.input,
              assistantModelPoolSource(dependencies.assistant),
            );
          if (voiceExternalMcpAction(call.action))
            return callThreadExternalMcp(
              dependencies,
              call.action,
              call.input,
              principal,
              undefined,
              authorized,
              admission.signal,
              admission.onlyIfReads,
            );
          if (call.action === "tools.selfCheck")
            return roomToolSelfCheck(call.input, undefined, {
              profile: await dependencies.assistant.profile(),
              ports: dependencies.assistantPorts,
            });
          if (
            ["tools.list", "tools.search", "tools.describe", "tools.status"].includes(call.action)
          )
            return roomManagementDiscovery(call.action, call.input);
          if (call.action === "servers.ssh.execute" && call.input.requestId !== call.requestId)
            throw new Error("SSH operation identity changed.");
          if (
            [
              "servers.list",
              "servers.get",
              "servers.ssh.execute",
              "servers.ssh.status",
              "servers.ssh.cancel",
            ].includes(call.action)
          )
            return dependencies.conversationDesktop.callAssistantThread(
              call.action,
              call.input,
              principal,
              authorized,
            );
          if (call.action === "servers.ssh.save" || call.action === "servers.ssh.remove") {
            if (
              call.input.operationId !== call.requestId ||
              typeof call.input.expectedInventoryRevision !== "string" ||
              !/^[a-f0-9]{64}$/.test(call.input.expectedInventoryRevision)
            )
              throw new Error("Server operation identity or inventory revision is missing.");
            return dependencies.globalServerManagement.call(
              call.action,
              { requestId: call.requestId, serverInput: call.input },
              principal,
              authorized,
            );
          }
          if (!isManagementAction(call.action))
            throw preEffectError("This global Room operation is unavailable.");
          if (
            ![
              "preferences.read",
              "preferences.status",
              "providers.status",
              "providers.operation.status",
              "projects.organization.read",
            ].includes(call.action) &&
            call.input.requestId !== call.requestId
          )
            throw new Error("Management operation identity changed.");
          return dependencies.globalAssistantManagement.call(
            call.action,
            call.input,
            principal,
            authorized,
          );
        }
        const principal = {
          kind: "assistant-thread" as const,
          threadId: call.threadId,
          projectId: call.projectId,
          provider: "assistant" as const,
        };
        let effectValid = () => true;
        const effectAuthorized = async () => effectValid() && (await authorized()) && effectValid();
        const qualifyEffect = <T>(effect: () => Promise<T>) =>
          dependencies.withRoomProjectScope(call, authorized, async (valid) => {
            effectValid = valid;
            try {
              return await effect();
            } finally {
              effectValid = () => true;
            }
          });
        if (isLiveStreamConversationTool(call.action)) {
          const action = call.action;
          return dependencies.withRoomProjectScope(call, authorized, async (valid, captured) => {
            const current = async () => valid() && (await authorized()) && valid();
            return await callLiveStreamConversationTool(
              dependencies.liveStream,
              action,
              call.input,
              current,
              (operation, approvalAuthority) =>
                requestLiveStreamStreamApproval(
                  dependencies.conversationDesktop,
                  captured.projectCwd,
                  principal,
                  operation,
                  approvalAuthority,
                ),
              principal,
            );
          });
        }
        if (voiceExternalMcpAction(call.action)) {
          // The capture is released before the call: an owner approval may stay open for minutes.
          const cwd = await dependencies.withRoomProjectScope(
            call,
            authorized,
            async (_valid, source) => source.projectCwd,
          );
          return callThreadExternalMcp(
            dependencies,
            call.action,
            call.input,
            principal,
            cwd,
            authorized,
            admission.signal,
            admission.onlyIfReads,
          );
        }
        if (isRoomBrowserAction(call.action))
          return dependencies.withRoomProjectScope(call, authorized, async (valid, captured) => {
            const current = async () => valid() && (await authorized()) && valid();
            return dependencies.roomBrowser.call(
              call.action,
              call.input,
              {
                environmentId: dependencies.engine.store.environmentId,
                projectId: call.projectId!,
                projectCwd: captured.projectCwd,
                threadId: call.threadId,
                deviceHash: admission.deviceHash,
              },
              call.requestId,
              current,
              undefined,
              async () =>
                (await dependencies.conversationDesktop.callAssistantThread(
                  "ui.tools.open",
                  { tab: "browser", projectHost: true },
                  {
                    threadId: call.threadId,
                    environmentId: dependencies.engine.store.environmentId,
                    projectId: call.projectId!,
                    targetProjectCwd: captured.projectCwd,
                    targetDeviceHash: captured.deviceHash,
                  },
                  current,
                )) as PreviewPresentation,
            );
          });
        if (
          isRoomFileAction(call.action) ||
          isRoomFolderAction(call.action) ||
          isRoomDevServerAction(call.action) ||
          isRoomTerminalAction(call.action)
        ) {
          const project = await dependencies.engine.store.project(call.projectId);
          const source = { ...principal, projectCwd: project.cwd };
          const input =
            isRoomFileWrite(call.action) ||
            isRoomTerminalWrite(call.action) ||
            ["devServers.start", "devServers.stop", "devServers.restart"].includes(call.action)
              ? { ...call.input, requestId: call.requestId }
              : call.input;
          const qualify = <T>(effect: () => Promise<T>) =>
            dependencies.withRoomProjectScope(call, authorized, async (valid, captured) => {
              if (captured.projectCwd !== source.projectCwd)
                throw new Error("Room resource project changed during review.");
              effectValid = valid;
              try {
                return await effect();
              } finally {
                effectValid = () => true;
              }
            });
          if (isRoomFolderAction(call.action))
            return dependencies.roomFiles.folders.call(
              call.action,
              input,
              source,
              effectAuthorized,
              qualify,
            );
          if (isRoomTerminalAction(call.action))
            return dependencies.roomTerminals.call(
              call.action,
              input,
              {
                ...source,
                environmentId: dependencies.engine.store.environmentId,
                deviceHash: admission.deviceHash,
              },
              effectAuthorized,
              qualify,
            );
          return isRoomFileAction(call.action)
            ? dependencies.roomFiles.call(call.action, input, source, effectAuthorized, qualify)
            : dependencies.roomDevServers.call(
                call.action,
                input,
                source,
                effectAuthorized,
                qualify,
              );
        }
        if (isRoomPrWatchAction(call.action))
          return dependencies.withRoomProjectScope(call, authorized, () =>
            callRoomPrWatch(dependencies.assistant.tracked.prWatch, call, authorized),
          );
        if (isRoomSessionFollowAction(call.action))
          return dependencies.withRoomProjectScope(call, authorized, () =>
            callRoomSessionFollow(
              {
                follow: (...args) => dependencies.assistant.followSession(...args),
                unfollow: (...args) => dependencies.assistant.unfollowSession(...args),
              },
              call,
              authorized,
            ),
          );
        if (call.family === "conversation" && projectVoiceDeviceAction(call.action)) {
          const action = call.action;
          const signal = dependencies.assistant.roomActions.effectSignal();
          const enabled = () => assertAgentDevicesEnabled(dependencies.engine.store);
          await enabled();
          return dependencies.withRoomProjectScope(call, authorized, async (valid, captured) => {
            const source = {
              threadId: call.threadId,
              projectId: principal.projectId,
              projectCwd: captured.projectCwd,
              signal,
            };
            const durable = roomDeviceAuthority(source, {
              outsideScope: (work) => dependencies.engine.store.db.outsideScope(work),
              current: () => dependencies.visibilityAdmission.currentIdentity(captured),
              thread: (id) => dependencies.assistant.threadBinding(id),
              project: (id) => dependencies.engine.store.project(id),
              visible: (check) =>
                dependencies.roomVisibleProject(
                  source.projectId,
                  source.threadId,
                  {
                    environmentId: admission.environmentId,
                    deviceHash: captured.deviceHash,
                    authorized: check,
                  },
                  captured.deviceHash,
                ),
              enabled,
              allowed: () => dependencies.assistant.roomActions.allowed(call),
            });
            return callRoomDevice(
              dependencies.deviceHost,
              dependencies.devicePreviews,
              action,
              call.input,
              source,
              async () => valid() && (await authorized()) && valid(),
              durable,
            );
          });
        }
        if (isAttachmentRead(call.action)) {
          const action = call.action;
          return dependencies.withRoomProjectScope(call, authorized, (valid) =>
            dependencies.conversationRuntimeReads.call(
              action,
              call.input,
              principal,
              async () => valid() && (await authorized()) && valid(),
              admission.seesImages === true,
            ),
          );
        }
        if (isRoomAppRead(call.action)) {
          if (call.action === "devices.list")
            await assertAgentDevicesEnabled(dependencies.engine.store);
          return dependencies.withRoomProjectScope(call, authorized, (valid, captured) =>
            callRoomAppRead(
              {
                projects: dependencies.conversationProject,
                devices: dependencies.deviceHost,
                monitors: dependencies.logMonitors,
              },
              call.action,
              call.input,
              principal,
              captured.projectCwd,
              async () => valid() && (await authorized()) && valid(),
            ),
          );
        }
        if (isRoomSessionAction(call.action)) {
          const input = validateRoomSessionAction(call.action, call.input, call.requestId);
          return dependencies.roomSessions.call(
            call.action,
            input,
            principal,
            effectAuthorized,
            qualifyEffect,
          );
        }
        if (
          call.action === "workspace.operation.status" ||
          call.action === "projects.organization.status"
        ) {
          const organizationStatus =
            call.action === "projects.organization.status"
              ? (validateRoomOrganization(call.action, call.input, call.requestId) as {
                  requestId: string;
                  originalInput?: Record<string, unknown>;
                })
              : undefined;
          if (organizationStatus && !organizationStatus.originalInput)
            throw new Error(
              "Inspect the original organization patch with its exact originalInput.",
            );
          const input = validateRoomWorkspaceAction(
            "workspace.operation.status",
            organizationStatus
              ? {
                  operationId: organizationStatus.requestId,
                  action: "organization.patch",
                  originalInput: organizationStatus.originalInput,
                }
              : call.input,
            call.requestId,
          ) as { operationId: string; action: string; originalInput: Record<string, unknown> };
          return dependencies.withRoomProjectScope(call, authorized, async (valid, source) => {
            const current = async () => valid() && (await authorized()) && valid();
            const owner = await dependencies.assistantWorkspaceOwner.lookup(
              dependencies.engine.store.environmentId,
              call.threadId,
              input.operationId,
            );
            if (!owner) return { state: "unknown" };
            const operationHash = createHash("sha256")
              .update(
                workspaceOperationJson({
                  action: input.action as typeof owner.action,
                  targetProjectCwd: source.projectCwd,
                  originalInput: input.originalInput,
                }),
                "utf8",
              )
              .digest("hex");
            if (
              owner.projectId !== call.projectId ||
              owner.targetProjectCwd !== source.projectCwd ||
              owner.action !== input.action ||
              owner.operationHash !== operationHash
            )
              throw new Error("Workspace original request identity changed.");
            if (
              owner.targetDeviceHash !== source.deviceHash ||
              owner.installationId !== source.installationId
            )
              throw new Error("Reconnect the original desktop device to inspect this request.");
            const captured = (await dependencies.conversationDesktop.callAssistantThread(
              "workspace.operation.status",
              input,
              {
                threadId: call.threadId,
                environmentId: dependencies.engine.store.environmentId,
                projectId: call.projectId,
                targetProjectCwd: source.projectCwd,
                targetDeviceHash: owner.targetDeviceHash,
              },
              current,
            )) as { relayId: string; envelope: unknown };
            return verifyWorkspaceReceipt(
              dependencies.nativeAdmissionOwner,
              captured,
              {
                environmentId: dependencies.engine.store.environmentId,
                threadId: call.threadId,
                projectId: call.projectId!,
                targetCwd: source.projectCwd,
                operationId: input.operationId,
                action: input.action,
                originalInput: input.originalInput,
              },
              current,
              source,
            );
          });
        }
        if (call.action === "workspace.sessions.submit.status") {
          const input = validateRoomWorkspaceAction(call.action, call.input, call.requestId);
          return dependencies.withRoomProjectScope(call, authorized, () =>
            dependencies.roomWorkspace.call(call.action, input, principal, authorized),
          );
        }
        if (call.action === "projects.organization.read") {
          const input = validateRoomOrganization(call.action, call.input, call.requestId);
          // The app answers with the whole project and knows no page fields.
          return dependencies.withRoomProjectScope(call, authorized, async (valid, source) =>
            organizationForAssistant(
              pageDesktopManagementSnapshot(
                await dependencies.conversationDesktop.callAssistantThread(
                  "organization.read",
                  {},
                  {
                    threadId: call.threadId,
                    environmentId: dependencies.engine.store.environmentId,
                    projectId: call.projectId,
                    targetProjectCwd: source.projectCwd,
                    targetDeviceHash: source.deviceHash,
                  },
                  async () => valid() && (await authorized()) && valid(),
                ),
                input,
              ),
            ),
          );
        }
        if (isRoomWorkspaceAction(call.action) || call.action === "projects.organization.patch") {
          const action =
            call.action === "projects.organization.patch" ? "organization.patch" : call.action;
          const input =
            call.action === "projects.organization.patch"
              ? validateRoomOrganization(call.action, call.input, call.requestId)
              : validateRoomWorkspaceAction(action, call.input, call.requestId);
          return describeWorkspaceTransfer(
            await dependencies.roomWorkspace.call(
              action,
              input,
              principal,
              effectAuthorized,
              (effect) =>
                dependencies.withRoomProjectScope(call, authorized, async (valid, source) => {
                  effectValid = valid;
                  try {
                    return await dependencies.workspaceTransferSource.run(
                      { valid, source },
                      effect,
                    );
                  } finally {
                    effectValid = () => true;
                  }
                }),
            ),
          );
        }
        if (isModelPoolConversationTool(call.action))
          return callModelPoolTool(
            call.action,
            call.input,
            assistantModelPoolSource(dependencies.assistant),
          );
        if (call.action === "tools.selfCheck")
          return roomToolSelfCheck(call.input, call.projectId, {
            profile: await dependencies.assistant.profile(),
            ports: dependencies.assistantPorts,
          });
        if (["tools.list", "tools.search", "tools.describe", "tools.status"].includes(call.action))
          return roomManagementDiscovery(call.action, call.input, call.projectId);
        if (
          (call.action.startsWith("preferences.") || call.action.startsWith("providers.")) &&
          isManagementAction(call.action)
        ) {
          if (
            !call.action.endsWith(".status") &&
            call.action !== "preferences.read" &&
            call.input.requestId !== call.requestId
          )
            throw new Error("Management operation identity changed.");
          return dependencies.globalAssistantManagement.call(
            call.action,
            call.input,
            {
              kind: "assistant-thread",
              threadId: call.threadId,
              environmentId: dependencies.engine.store.environmentId,
            },
            authorized,
          );
        }
        if (call.action === "sessions.list")
          return dependencies.withRoomProjectScope(call, authorized, async () => {
            const { list } = await dependencies.projectSessionList(call.projectId!);
            return conversationSessionPage(
              agentSessionRows(list).map((row) => ({ ...row, busy: row.status === "running" })),
              call.input,
            );
          });
        if (call.action === "sessions.read")
          return dependencies.withRoomProjectScope(call, authorized, async () => {
            const target = await dependencies.featureSession(String(call.input.sessionId));
            if (target.projectId !== call.projectId)
              throw new Error("Conversation belongs to another project.");
            return sessionConversationPage(
              { ...target.session, busy: target.status === "running" },
              call.input,
              await dependencies.localSessionReference(target.session.id),
            );
          });
        if (threadCrewAction(call.action)) {
          if (call.input.operationId !== undefined && call.input.operationId !== call.requestId)
            throw new Error("Crew operation identity changed.");
          return dependencies.conversationThreadCrews.call(
            call.action,
            call.input,
            principal,
            effectAuthorized,
            qualifyEffect,
          );
        }
        if (THREAD_WORK_ACTIONS.has(call.action))
          return dependencies.conversationThreadWork.call(
            call.action,
            call.input,
            principal,
            effectAuthorized,
            call.requestId,
            qualifyEffect,
          );
        if (isManagementAction(call.action)) {
          if (
            call.input.requestId !== undefined &&
            call.input.requestId !== call.requestId &&
            !call.action.endsWith(".status")
          )
            throw new Error("Management operation identity changed.");
          if (call.action === "history.import.status")
            throw new Error("Choose a real focused session for history import status.");
          return dependencies.conversationManagement.call(
            call.action,
            call.input,
            principal,
            effectAuthorized,
            qualifyEffect,
          );
        }
        if (call.action === "notes.list" || call.action === "notes.read")
          return dependencies.withRoomProjectScope(call, authorized, () =>
            dependencies.conversationWorkspace.call(
              call.action as ConversationTool,
              call.input,
              principal,
              undefined,
              authorized,
            ),
          );
        if (["notes.create", "notes.update", "notes.delete"].includes(call.action))
          return dependencies.roomProjectNotes.call(
            call.action,
            { requestId: call.requestId, noteInput: call.input },
            principal,
            effectAuthorized,
            qualifyEffect,
          );
        if (call.action === "inbox.list")
          return dependencies.withRoomProjectScope(call, authorized, async () => {
            const result = hostInbox(
              {
                sessions: (await dependencies.projectSessionList(call.projectId!)).list,
                tasks: await dependencies.tasks.list(),
                epics: await dependencies.epics.list(),
                automations: await dependencies.automations.list(),
                threads: [],
              },
              call.projectId,
            );
            return {
              ...managementPage(result.items, call.input),
              scope: result.scope,
              socialIncluded: false,
              externalProviderInboxAvailable: false,
            };
          });
        if (call.action === "inbox.providers.status")
          return dependencies.withRoomProjectScope(call, authorized, async () =>
            roomInboxProviderStatus(),
          );
        if (isRoomInboxAction(call.action))
          return dependencies.withRoomProjectScope(call, authorized, async (valid, source) =>
            ports.roomInbox.call(
              call.action,
              call.input,
              {
                environmentId: dependencies.engine.store.environmentId,
                threadId: call.threadId,
                projectId: call.projectId!,
                projectCwd: source.projectCwd,
                deviceHash: source.deviceHash,
              },
              call.requestId,
              async () => valid() && (await authorized()) && valid(),
            ),
          );
        if (call.action.startsWith("inbox."))
          throw preEffectError(
            "Project Room inbox remote transport requires a qualified owner workflow.",
          );
        throw preEffectError("This project Room operation is unavailable in text turns.");
      });
      if (call.projectId && !hasRoomProjectCapture(call.projectId)) {
        // These return public schemas or application-wide metadata, never a
        // project read. A missing fence on project data must not be repaired by
        // attaching a later cwd after the data has already been read.
        const metadataOnly = [
          "models.pool.list",
          "tools.list",
          "tools.search",
          "tools.describe",
          "tools.status",
          "preferences.read",
          "preferences.patch",
          "preferences.status",
          "providers.status",
          "providers.quota.refresh",
          "providers.operation.status",
        ].includes(call.action);
        if (!metadataOnly)
          throw new Error("Room project data was not captured under its source permit.");
        await dependencies.withRoomProjectScope(call, authorized, async () => undefined);
      }
      return value;
    },
  });
  dependencies.assistantPorts.roomManagement = async (call, admission) => {
    if (!(await dependencies.assistant.roomActions.allowed(call)))
      throw preEffectError("Assistant permission does not allow this operation or project.");
    const ownedAdmission = dependencies.assistant.roomActions.capture(call, admission);
    return dependencies.assistant.actionJournal.run(
      call,
      dependencies.engine.store.environmentId,
      () => dispatch(call, ownedAdmission),
      call.family === "conversation" && ["devices.start", "devices.boot"].includes(call.action),
    );
  };
}

function roomInboxProviderStatus() {
  return {
    state: "unknown",
    supportedProviders: ["github", "jira"],
    credentialsChecked: false,
    reason:
      "Call inbox.providers.connections to check connections. Supply github or jira to inbox.providers.list and keep its accountProof for follow-up operations. Read a Jira board to obtain its snapshotId.",
  };
}
