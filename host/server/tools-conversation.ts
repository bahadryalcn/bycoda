import { createHash, randomUUID } from "node:crypto";
import { withVoiceDesktop, voiceDesktopSignal } from "../desktop/desktop-voice-interruption";
import { browserOrigin, chromeDocument } from "../browser/browser-document";
import { createWork } from "../tasks/work-request";
import { quotaAllowsAgentAction } from "../delegation/service";
import { agentToolAllowed, withDelegateModelRequirement } from "../delegation/tools";
import { isPassiveManagedTool } from "../conversation/tool-management";
import { conversationLeaseOwner } from "../devices/lease-holder";
import { assertAgentDevicesEnabled, readAgentDevicesEnabled } from "../devices/device-agent-access";
import {
  sourceCalls,
  sshMachineArguments,
  withSshMachines,
} from "../devices/ssh/device-source-router";
import { isSshSourceId } from "../devices/ssh/ssh-endpoint";
import { deviceRecordingsOf } from "../devices/device-recording";
import { isDeviceRecordingTool } from "../devices/device-recording-tools";
import { runDeviceOpen, type DeviceOpenInput, type DeviceOpenPanel } from "../devices/device-open";
import { dirname } from "node:path";
import { sessionConversationPage } from "../../src/features/agent-app/model/sessionConversation";
import type { DeviceAction } from "../../src/features/devices/types";
import type { DeviceSummary } from "../../src/shared/model/host-contracts/native-devices";
import type { DevServerDetails } from "../../src/features/host-tools/devServerTypes";
import { localSessionLinkFields } from "../../src/features/sessions/model/localSessionReference";
import { sessionWorkCwd } from "../../src/features/sessions/model/session";
import { conversationSessionPage } from "../../src/shared/model/conversationSessionPage";
import { isDesktopControlConversationTool } from "../conversation/conversation-desktop-control-tools";
import {
  callFileConversationTool,
  isFileConversationTool,
} from "../conversation/conversation-file-tools";
import { isEpicWriteTool } from "../conversation/conversation-epic-tools";
import {
  conversationExternalMcp,
  isExternalMcpTool,
  isMcpConnectionTool,
  isMcpSignInTool,
  type ExternalMcpCallContext,
} from "../conversation/conversation-external-mcp-tools";
import { isSecretTool } from "../secrets/secret-schemas";
import { isPullRequestTool } from "../pull-requests/pull-request-tools";
import {
  isSessionStartTool,
  startSession,
  placeStartedSession,
} from "../conversation/conversation-session-start";
import { modelEffortSetting } from "../../src/features/sessions/model/models";
import { placeSessionInFolder } from "../sessions/session-folder-placement";
import { finished } from "../sessions/session-completion-notice";
import { conversationProgress, waitForSessions } from "../sessions/session-wait";
import { conversationVisibleProjects } from "../conversation/conversation-visible-projects";
import { ownedByOtherWork } from "../sessions/session-owner";
import { readDisabledModels } from "../providers/disabled-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import { assertHostProviderAccount } from "../providers/provider-accounts";
import { applyDisabledModels } from "../domains/models/disabled-models";
import { buildLocalSessionLink } from "../../src/features/sessions/model/localSessionReference";
import {
  conversationListArguments,
  pageConversationListResult,
} from "../conversation/conversation-list-page";
import { crewToolGate } from "../crews/crew-tools";
import { isManagementAction } from "../conversation/conversation-management-tools";
import {
  type ConversationPreviewInput,
  type PreviewBrowserState,
  type PreviewPresentation,
  visibleBrowserPanel,
} from "../conversation/conversation-preview";
import { isProjectConversationTool } from "../conversation/conversation-project-tools";
import { isRuntimeReadConversationTool } from "../conversation/conversation-runtime-read-tools";
import { isMailConversationTool } from "../conversation/conversation-mail-tools";
import { isStewardConversationTool } from "../conversation/conversation-steward-tools";
import { isTaskQueueTool } from "../conversation/conversation-task-queue-tools";
import {
  TASK_READ_TOOLS,
  callConversationTaskRead,
  conversationWorkChoices,
  normalizeConversationTaskConfiguration,
} from "../conversation/conversation-task-tools";
import {
  sessionConversationToolCatalog,
  validateSessionConversationTool,
} from "../conversation/conversation-tools";
import {
  callVisualConversationTool,
  isVisualConversationTool,
} from "../conversation/conversation-visual-tools";
import {
  callImageConversationTool,
  isImageConversationTool,
} from "../conversation/conversation-image-tools";
import {
  callStudioConversationTool,
  isStudioConversationTool,
} from "../conversation/conversation-studio-tools";
import { isWorkspaceConversationTool } from "../conversation/conversation-workspace-tools";
import { isHeadlessConversationTool } from "../headless/headless-tools";
import { awaitedOperation, operationStage } from "../execution/awaited-operation";
import { openDevServerBrowser } from "../dev-servers/dev-server-browser";
import { listRunningBackgroundCommands } from "../dev-servers/running-background-commands";
import {
  RUNTIME_LOG_CONVERSATION_ACTIONS,
  callRuntimeLogAction,
} from "../execution/runtime-log-conversation";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import { resolveHostWorktreeAsync } from "../git/git-worktrees";
import {
  callLiveStreamConversationTool,
  isLiveStreamConversationTool,
  requestLiveStreamStreamApproval,
} from "../live-stream/tools";
import { hubGatewayTools } from "../mcp/hub/external-tools";
import { managedDiscoveryResult, managedMcpCatalog } from "../mcp/http/grant-scope";
import { combineAbortSignals } from "../mcp/http/request-gate";
import { readHarnessSkill, searchHarnessSkills } from "../skills/harness-skills";
import type { ServerBindings } from "./bindings";
import { currentWorkFiles, validateWorkFiles } from "../attachments/work-attachments";
import type { HttpToolRequest } from "./http-tool-context";
import { hostDegradedSince } from "./support";
import { handleAssistantThreadTools } from "./tools-assistant-thread";
export async function dispatchConversationTools(
  dependencies: Pick<
    ServerBindings,
    | "conversationAccess"
    | "completionNotices"
    | "engine"
    | "attachmentOwnership"
    | "projectSessionList"
    | "localSessionReference"
    | "models"
    | "featureSession"
    | "assistant"
    | "roomNotebook"
    | "roomWorkspace"
    | "conversationThreadCrews"
    | "conversationThreadWork"
    | "conversationManagement"
    | "conversationDesktopControl"
    | "conversationWorkspace"
    | "conversationRuntimeReads"
    | "liveStream"
    | "featureMeta"
    | "inHost"
    | "conversationDesktop"
    | "explicitSkillNames"
    | "crews"
    | "conversationStewards"
    | "conversationTaskQueue"
    | "conversationDelegation"
    | "conversationEpics"
    | "conversationSecrets"
    | "mcpHub"
    | "pullRequestTools"
    | "gitService"
    | "conversationProject"
    | "browserRuntime"
    | "workspace"
    | "runtimeLogs"
    | "runtimeLogWaiter"
    | "refreshLogSources"
    | "logMonitors"
    | "deviceHost"
    | "devicePreviews"
    | "conversationPreviews"
    | "headlessPages"
    | "sharedBrowser"
    | "tasks"
    | "devServers"
    | "diagnostics"
  > &
    Partial<Pick<ServerBindings, "studio">>,
  request: Pick<
    HttpToolRequest,
    | "conversationPrincipal"
    | "params"
    | "token"
    | "result"
    | "endResult"
    | "response"
    | "tokenHash"
    | "voiceBrowserOwner"
    | "signal"
    | "ingress"
  >,
) {
  if (!request.conversationPrincipal)
    throw new Error("A scoped conversation credential is required.");
  const boundPrincipal = request.conversationPrincipal;
  if (boundPrincipal.kind === "assistant-thread")
    return await handleAssistantThreadTools(dependencies, { boundPrincipal, request });
  return await dependencies.engine.store.db.withAuthorization(
    dependencies.conversationAccess.authorization(request.token),
    async () => {
      const action = String(request.params.action ?? "");
      const originalArgs = request.params.input as Record<string, unknown>;
      validateSessionConversationTool(action, originalArgs);
      if (action.startsWith("devices.")) await assertAgentDevicesEnabled(dependencies.engine.store);
      const role = await dependencies.conversationDelegation.agentRole(boundPrincipal.sessionId);
      const advisorCatalog =
        role === "advisor"
          ? managedMcpCatalog(undefined, true).filter(
              (tool) =>
                tool.group === "conversation" &&
                (isPassiveManagedTool(tool) || tool.action === "agents.send"),
            )
          : undefined;
      // The MCP gateway itself limits an advisor to read tools (approval-policy.ts).
      if (
        advisorCatalog &&
        !advisorCatalog.some((tool) => tool.action === action) &&
        !isExternalMcpTool(action)
      )
        throw new Error("Advisors can only read and message their parent.");
      if (role === "advisor" && action === "agents.send" && originalArgs.runId !== "parent")
        throw new Error("Advisors can message their parent only.");
      const crewAllows = await crewToolGate(dependencies, boundPrincipal, action);
      // An SSH device source is served by this Host; any other machine is relayed to the desktop.
      const sshMachine =
        action.startsWith("devices.") && isSshSourceId(originalArgs.machineId)
          ? originalArgs.machineId
          : undefined;
      const listedArgs = conversationListArguments(action, originalArgs);
      let args = sshMachine ? sshMachineArguments(action, listedArgs, sshMachine) : listedArgs;
      let workAttachments: ReturnType<typeof currentWorkFiles> | undefined;
      if (args.includeAttachments !== undefined) {
        args = { ...args };
        delete args.includeAttachments;
        if (originalArgs.includeAttachments === true) {
          const source = await dependencies.featureSession(boundPrincipal.sessionId);
          if (source.projectId !== boundPrincipal.projectId)
            throw new Error("Session belongs to another project.");
          workAttachments = currentWorkFiles(source.session.blocks);
          await validateWorkFiles(dependencies, { attachments: workAttachments });
          if (!action.startsWith("crews.")) args.attachments = workAttachments;
        }
      }
      const deviceCalls = () => sourceCalls(dependencies.deviceHost, sshMachine);
      const scopedDeviceAuthorized = async () => {
        const current = await dependencies.conversationAccess.principalForToken(request.token);
        return (
          !!current &&
          current.sessionId === boundPrincipal.sessionId &&
          current.projectId === boundPrincipal.projectId
        );
      };
      const scopedDeviceEffect = { authorized: scopedDeviceAuthorized };
      const projectId = boundPrincipal.projectId;
      const project = await dependencies.engine.store.project(projectId);
      const presentDevice = async (deviceId: string) =>
        (await dependencies.conversationDesktop.call(
          "ui.tools.open",
          {
            tab: "devices",
            deviceId,
            ...(sshMachine
              ? { deviceSourceId: sshMachine }
              : args.machineId !== undefined
                ? { machineId: args.machineId }
                : { projectHost: true }),
          },
          project.cwd,
          boundPrincipal,
          scopedDeviceAuthorized,
        )) as { open: boolean; panels?: ReadonlyArray<DeviceOpenPanel> };
      const presentBrowser = async () =>
        (await dependencies.conversationDesktop.call(
          "ui.tools.open",
          { tab: "browser", projectHost: true },
          project.cwd,
          boundPrincipal,
          scopedDeviceAuthorized,
        )) as PreviewPresentation;
      const visibleProjects = conversationVisibleProjects(
        dependencies.engine.store,
        dependencies.conversationDesktop,
        boundPrincipal,
        project.cwd,
        scopedDeviceAuthorized,
      );
      const mailAllowed =
        !request.voiceBrowserOwner &&
        (request.ingress === undefined || request.ingress === "direct") &&
        !project.cwd.startsWith("remote://") &&
        role === "owner";
      if (isLiveStreamConversationTool(action)) {
        request.result = await callLiveStreamConversationTool(
          dependencies.liveStream,
          action,
          args,
          scopedDeviceAuthorized,
          (operation, authorized) =>
            requestLiveStreamStreamApproval(
              dependencies.conversationDesktop,
              project.cwd,
              boundPrincipal,
              operation,
              authorized,
            ),
          boundPrincipal,
        );
      } else if (isManagementAction(action)) {
        request.result = await dependencies.conversationManagement.call(
          action,
          args,
          boundPrincipal,
          scopedDeviceAuthorized,
        );
      } else if (isDesktopControlConversationTool(action)) {
        const cwd = sessionWorkCwd(
          (await dependencies.featureMeta(boundPrincipal.sessionId)).session,
        );
        request.result = await withVoiceDesktop(request.response, () => {
          const signal = voiceDesktopSignal();
          return dependencies.conversationDesktopControl.call(
            action,
            args,
            boundPrincipal,
            cwd,
            async () => !signal?.aborted && (await scopedDeviceAuthorized()) && !signal?.aborted,
          );
        });
      } else if (action === "sessions.projects.list") {
        request.result = await visibleProjects.list(
          Number(args.offset ?? 0),
          Number(args.limit ?? 30),
        );
      } else if (action === "sessions.wait") {
        const target = typeof args.projectId === "string" ? args.projectId : projectId;
        if (target === projectId && !(await dependencies.inHost(boundPrincipal.sessionId)))
          throw new Error("Waiting requires a Host conversation.");
        const { harness } = (await dependencies.featureMeta(boundPrincipal.sessionId)).session;
        request.result = await dependencies.completionNotices.observe(
          boundPrincipal.sessionId,
          () =>
            waitForSessions(args, {
              projectId: target,
              provider: harness,
              session: dependencies.featureSession,
              subscribe: (wake) => dependencies.engine.store.subscribeChanges(wake),
              visible: () => visibleProjects.require(target),
              authorized: scopedDeviceAuthorized,
              signal: combineAbortSignals(
                request.signal,
                dependencies.conversationAccess.revocationSignal?.(request.token),
              ),
            }),
        );
      } else if (action === "sessions.list" || action === "sessions.read") {
        const { projectId: requestedProject, ...sessionArgs } = args;
        const targetProjectId = typeof requestedProject === "string" ? requestedProject : projectId;
        const targetProject = (await visibleProjects.require(targetProjectId)) ?? project;
        let seenResult: string | undefined;
        if (targetProjectId === projectId && !(await dependencies.inHost(boundPrincipal.sessionId)))
          request.result = await dependencies.conversationDesktop.call(
            action,
            sessionArgs,
            project.cwd,
            boundPrincipal,
            async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
          );
        else if (action === "sessions.list") {
          const { list } = await dependencies.projectSessionList(targetProjectId);
          const page = conversationSessionPage(
            list.map((row) => ({ ...row, busy: row.status === "running" })),
            sessionArgs,
          );
          if (!(await dependencies.conversationAccess.principalForToken(request.token)))
            throw new Error("Session authority revoked.");
          request.result = {
            cwd: targetProject.cwd,
            total: page.total,
            nextCursor: page.nextCursor,
            state: page.state,
            sessions: await Promise.all(
              page.sessions.map(async (session) => {
                const locator = await dependencies.localSessionReference(session.id);
                return {
                  id: session.id,
                  title: session.title,
                  harness: session.harness,
                  model: session.model,
                  busy: session.status === "running",
                  hasDraft: !!session.draft,
                  updatedAt: session.updatedAt,
                  lastActivityAt:
                    session.runActivity?.lastActivityAt ?? session.lastActivityAt ?? null,
                  runActivity: session.runActivity ?? null,
                  ...(locator ? localSessionLinkFields(locator, session.title) : {}),
                };
              }),
            ),
          };
        } else {
          const target = await dependencies.featureSession(String(sessionArgs.sessionId));
          if (target.projectId !== targetProjectId)
            throw new Error("Conversation belongs to another project");
          request.result = sessionConversationPage(
            { ...target.session, busy: target.status === "running" },
            sessionArgs,
            await dependencies.localSessionReference(target.session.id),
          );
          // An earlier page does not show the result.
          if (sessionArgs.before === undefined && finished(conversationProgress(target)))
            seenResult = target.session.id;
        }
        if (!(await scopedDeviceAuthorized())) throw new Error("Session authority revoked.");
        if (seenResult)
          await dependencies.completionNotices.acknowledge(boundPrincipal.sessionId, [seenResult]);
      } else if (action === "skills.search")
        request.result = await searchHarnessSkills(
          sessionWorkCwd((await dependencies.featureMeta(boundPrincipal.sessionId)).session),
          args,
          undefined,
          boundPrincipal.sessionId,
          await dependencies.explicitSkillNames(boundPrincipal.sessionId),
          (await dependencies.featureMeta(boundPrincipal.sessionId)).session.harness,
          (await dependencies.featureMeta(boundPrincipal.sessionId)).session.modelSettings,
        );
      else if (action === "skills.read")
        request.result = await readHarnessSkill(
          sessionWorkCwd((await dependencies.featureMeta(boundPrincipal.sessionId)).session),
          {
            name: String(args.name),
            source: typeof args.source === "string" ? args.source : undefined,
            scope: typeof args.scope === "string" ? args.scope : undefined,
            offset: args.offset as number | undefined,
            maxChars: args.maxChars as number | undefined,
          },
          undefined,
          boundPrincipal.sessionId,
          await dependencies.explicitSkillNames(boundPrincipal.sessionId),
          (await dependencies.featureMeta(boundPrincipal.sessionId)).session.harness,
          (await dependencies.featureMeta(boundPrincipal.sessionId)).session.modelSettings,
        );
      else if (action.startsWith("crews."))
        request.result = await dependencies.crews.call(
          action,
          args,
          projectId,
          boundPrincipal,
          workAttachments,
        );
      else if (isRuntimeReadConversationTool(action))
        request.result = await dependencies.conversationRuntimeReads.call(
          action,
          args,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (isStewardConversationTool(action))
        request.result = await dependencies.conversationStewards.call(
          action,
          args,
          boundPrincipal,
          (await dependencies.featureSession(boundPrincipal.sessionId)).session,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (isTaskQueueTool(action))
        request.result = await dependencies.conversationTaskQueue.call(
          action,
          args,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (isEpicWriteTool(action))
        request.result = await dependencies.conversationEpics.call(
          action,
          args,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (isPullRequestTool(action)) {
        const authorized = async () =>
          !!(await dependencies.conversationAccess.principalForToken(request.token));
        request.result = await dependencies.pullRequestTools.call(
          action,
          args,
          boundPrincipal,
          authorized,
          {
            delegated: role !== "owner",
            projectCwd: project.cwd,
            // The Host's own push (upstream set when missing), beside the running session.
            push: async (checkout) => {
              await dependencies.gitService.action(
                { projectId, cwd: checkout, action: "push" },
                { authorized },
              );
            },
            // The same native approval inbox.prAction uses, Full access answer included.
            approve: (operation) =>
              dependencies.conversationWorkspace.approveInboxWrite(
                operation,
                project.cwd,
                boundPrincipal,
                authorized,
              ),
          },
        );
      } else if (isSessionStartTool(action))
        request.result = await startSession(args, boundPrincipal, scopedDeviceAuthorized, {
          session: dependencies.featureSession,
          effortSetting: async (harness, model, effort) => {
            const catalog = await dependencies.models(
              typeof args.projectId === "string" ? args.projectId : projectId,
              true,
              false,
              { provider: harness, model },
            );
            const candidate = catalog.models[harness]?.find((item) => item.id === model);
            const setting = candidate && modelEffortSetting(candidate);
            return setting?.options.some((option) => option.value === effort)
              ? setting.id
              : undefined;
          },
          place: (sessionId, folder, requestId) =>
            placeStartedSession(dependencies.engine.store, sessionId, folder, async () => {
              const target =
                typeof args.projectId === "string"
                  ? await visibleProjects.require(args.projectId)
                  : undefined;
              return placeSessionInFolder(dependencies.engine.store, {
                sessionId,
                folder,
                requestId,
                principal: boundPrincipal,
                ...(target
                  ? { target: { projectId: String(args.projectId), cwd: target.cwd } }
                  : {}),
                authorized: scopedDeviceAuthorized,
              });
            }),
          reachable: visibleProjects.require,
          acceptedProjectId: (id, commandId) =>
            dependencies.engine.store.acceptedProjectId(id, commandId),
          owned: (starter) => ownedByOtherWork(dependencies.engine.store, starter),
          offered: async (harness, model) => {
            // An unreadable provider list offers nothing here: this picks a model unasked.
            const [off, disabled] = await Promise.all([
              readDisabledProviders(dependencies.engine.store),
              readDisabledModels(dependencies.engine.store),
            ]);
            if (off?.includes(harness)) return false;
            // Asked only after the destination project passed its reachability check.
            const catalog = applyDisabledModels(
              await dependencies.models(
                typeof args.projectId === "string" ? args.projectId : projectId,
                true,
                false,
                { provider: harness, model },
              ),
              disabled,
            );
            return !!catalog.models[harness]?.some((candidate) => candidate.id === model);
          },
          assertAccount: (harness, providerAccountId) =>
            assertHostProviderAccount(harness, providerAccountId),
          checkQuota: (harness, model, providerAccountId) =>
            dependencies.conversationDelegation.checkAccountQuota?.({
              harness,
              model,
              ...(providerAccountId ? { providerAccountId } : {}),
            }) ?? Promise.resolve(undefined),
          create: (command, author, conversationStart) =>
            dependencies.engine.withMessageAuthor(author, () =>
              dependencies.engine.command(command, undefined, { conversationStart }),
            ),
          link: async (sessionId) => {
            const locator = await dependencies.localSessionReference(sessionId);
            return locator && buildLocalSessionLink(locator);
          },
        });
      else if (
        isExternalMcpTool(action) ||
        isMcpSignInTool(action) ||
        isMcpConnectionTool(action)
      ) {
        const own = (await dependencies.featureMeta(boundPrincipal.sessionId)).session;
        const callSignal = combineAbortSignals(
          request.signal,
          dependencies.conversationAccess.revocationSignal?.(request.token),
        );
        const callContext: ExternalMcpCallContext & { signal?: AbortSignal } = {
          principal: boundPrincipal,
          cwd: project.cwd,
          ...(role !== "advisor" &&
          ["inbox.providers.connections", "inbox.providers.list", "inbox.result"].every((action) =>
            crewAllows({ action }),
          )
            ? {
                ...(crewAllows({ action: "mcp.tools.call" }) &&
                crewAllows({ action: "mcp.messages" }) &&
                dependencies.conversationWorkspace?.privateMessages
                  ? {
                      managedMessages: dependencies.conversationWorkspace.privateMessages(
                        boundPrincipal,
                        async () =>
                          !callSignal?.aborted &&
                          !!(await dependencies.conversationAccess.principalForToken(
                            request.token,
                          )),
                      ),
                    }
                  : {}),
                managedRequest: async (operation, input, cachedOnly) => {
                  callSignal?.throwIfAborted();
                  return dependencies.conversationWorkspace.call(
                    operation,
                    input,
                    boundPrincipal,
                    undefined,
                    async () =>
                      !!(await dependencies.conversationAccess.principalForToken(request.token)),
                    { cachedOnly },
                  );
                },
              }
            : {}),
          // Same gates as the inbox.comment tool: never an advisor, and the crew must allow it.
          ...(role !== "advisor" &&
          ["inbox.comment", "inbox.result"].every((action) => crewAllows({ action }))
            ? {
                managedWorkspace: async (operation, input) => {
                  callSignal?.throwIfAborted();
                  return dependencies.conversationWorkspace.call(
                    operation,
                    input,
                    boundPrincipal,
                    undefined,
                    async () =>
                      !!(await dependencies.conversationAccess.principalForToken(request.token)) &&
                      !callSignal?.aborted,
                    { cachedOnly: false },
                  );
                },
              }
            : {}),
          modelSettings: own.modelSettings,
          runtimeMode: own.runtimeMode,
          authorized: async () =>
            !!(await dependencies.conversationAccess.principalForToken(request.token)),
          parentSession: async (id) => {
            const { session } = await dependencies.featureMeta(id);
            return { runtimeMode: session.runtimeMode, title: session.title };
          },
          delegation: () =>
            dependencies.conversationDelegation.mcpDelegation(
              boundPrincipal.sessionId,
              own.modelSettings,
            ),
          ...(typeof dependencies.engine.beginMcpExecuteProgress === "function"
            ? {
                onPlanProgress: (target) =>
                  dependencies.engine.beginMcpExecuteProgress(boundPrincipal.sessionId, target),
              }
            : {}),
          ...(callSignal ? { signal: callSignal } : {}),
        };
        request.result = await conversationExternalMcp(
          dependencies.mcpHub,
          () => hubGatewayTools(dependencies.mcpHub),
          dependencies.conversationDesktop,
        ).call(action, args, callContext);
      } else if (isSecretTool(action))
        request.result = await dependencies.conversationSecrets.call(
          action,
          args,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (isProjectConversationTool(action))
        request.result = await dependencies.conversationProject.call(
          action,
          args,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (isStudioConversationTool(action)) {
        if (!dependencies.studio) throw new Error("Bycoda Studio is unavailable on this Host.");
        const own = await dependencies.featureMeta(boundPrincipal.sessionId);
        if (own.projectId !== projectId)
          throw new Error("Conversation belongs to another project.");
        const root = await resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session));
        const callSignal = combineAbortSignals(
          request.signal,
          dependencies.conversationAccess.revocationSignal?.(request.token),
        );
        request.result = await callStudioConversationTool(root, action, args, {
          studio: dependencies.studio,
          sessionId: boundPrincipal.sessionId,
          projectId,
          authorized: scopedDeviceAuthorized,
          ...(callSignal ? { signal: callSignal } : {}),
        });
      } else if (isVisualConversationTool(action) || isImageConversationTool(action)) {
        const own = await dependencies.featureMeta(boundPrincipal.sessionId);
        if (own.projectId !== projectId)
          throw new Error("Conversation belongs to another project.");
        const root = await resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session));
        const dataDir = dirname(dependencies.engine.store.attachmentDir);
        request.result = isImageConversationTool(action)
          ? await callImageConversationTool(root, action, args, {
              session: own.session,
              projectId,
              engine: dependencies.engine,
              authorized: scopedDeviceAuthorized,
            })
          : await callVisualConversationTool(root, action, args, scopedDeviceAuthorized, {
              browser: dependencies.browserRuntime,
              dataDir,
              readTheme: async (signal) => {
                const reply = await dependencies.conversationDesktop.call(
                  "ui.background.read",
                  { target: "project", limit: 1 },
                  project.cwd,
                  boundPrincipal,
                  scopedDeviceAuthorized,
                  undefined,
                  signal,
                );
                return (reply as { visualScheme?: unknown } | null)?.visualScheme;
              },
              readBackground: (input) =>
                dependencies.conversationDesktop.call(
                  "ui.background.read",
                  input,
                  project.cwd,
                  boundPrincipal,
                  scopedDeviceAuthorized,
                ),
              applyBackground: (input) =>
                dependencies.conversationDesktop.call(
                  "ui.background.apply",
                  input,
                  project.cwd,
                  boundPrincipal,
                  scopedDeviceAuthorized,
                ),
              saveBackground: (input) =>
                dependencies.conversationDesktop.call(
                  "ui.background.save",
                  input,
                  project.cwd,
                  boundPrincipal,
                  scopedDeviceAuthorized,
                ),
            });
      } else if (isHeadlessConversationTool(action)) {
        const own = await dependencies.featureMeta(boundPrincipal.sessionId);
        if (own.projectId !== projectId)
          throw new Error("Conversation belongs to another project.");
        request.result = await awaitedOperation(action, async () => {
          const root = await operationStage("workspaceLookup", () =>
            resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session)),
          );
          const pages = dependencies.headlessPages.call(action, args, {
            projectId,
            sessionId: boundPrincipal.sessionId,
            root,
            authorized: scopedDeviceAuthorized,
          });
          if (action !== "headless.close" || args.servers !== true) return await pages;
          // A page that fails to close must not leave the servers running, or the reverse.
          const [closed, servers] = await Promise.all([
            pages.catch((error: unknown) => ({
              ok: false,
              exitCode: 1,
              text: error instanceof Error ? error.message : String(error),
            })),
            dependencies.devServers.stopStartedBy(
              { owner: `${projectId}\0${boundPrincipal.sessionId}` },
              [{ id: project.id, name: project.name, path: project.cwd }],
              async () => {
                if (!(await scopedDeviceAuthorized()))
                  throw new Error("Session authority revoked.");
              },
            ),
          ]);
          return {
            ...closed,
            ok: closed.ok && servers.every((server) => server.state === "stopped"),
            servers,
          };
        });
      } else if (isFileConversationTool(action)) {
        const own = await dependencies.featureMeta(boundPrincipal.sessionId);
        if (own.projectId !== projectId)
          throw new Error("Conversation belongs to another project.");
        const root = await resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session));
        request.result = await callFileConversationTool(
          root,
          action,
          args,
          async (command, input) => {
            if (!(await dependencies.conversationAccess.principalForToken(request.token)))
              throw new Error("Session authority revoked.");
            return await dependencies.workspace.run(command, input, request.tokenHash);
          },
        );
        if (!(await dependencies.conversationAccess.principalForToken(request.token)))
          throw new Error("Session authority revoked.");
      } else if (isMailConversationTool(action)) {
        if (!mailAllowed)
          throw new Error(
            request.voiceBrowserOwner
              ? "Mail tools are unavailable in voice conversations."
              : "Mail tools are only available in a local owner conversation.",
          );
        const own = await dependencies.featureMeta(boundPrincipal.sessionId);
        if (own.projectId !== projectId)
          throw new Error("Conversation belongs to another project.");
        const delegation = await dependencies.conversationDelegation.mcpDelegation?.(
          boundPrincipal.sessionId,
          own.session.modelSettings,
        );
        if (delegation)
          throw new Error("Mail tools are only available in a local owner conversation.");
        const mailAuthorized = async () => {
          const current = await dependencies.conversationAccess.principalForToken(request.token);
          return (
            current?.kind === "session" &&
            current.sessionId === boundPrincipal.sessionId &&
            current.projectId === boundPrincipal.projectId &&
            current.provider === boundPrincipal.provider
          );
        };
        request.result = await dependencies.conversationDesktop.call(
          action,
          args,
          project.cwd,
          boundPrincipal,
          mailAuthorized,
          async () => {
            const latest = await dependencies.featureMeta(boundPrincipal.sessionId);
            return latest.projectId === projectId && latest.session.runtimeMode === "full-access";
          },
        );
        if (!(await mailAuthorized())) throw new Error("Session authority revoked.");
      } else if (isWorkspaceConversationTool(action))
        request.result = await dependencies.conversationWorkspace.call(
          action,
          args,
          boundPrincipal,
          (await dependencies.featureSession(boundPrincipal.sessionId)).session,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
      else if (action === "tools.list") {
        const agentCaps = await dependencies.conversationDelegation
          .availableCapabilities?.(boundPrincipal)
          .catch(() => undefined);
        request.result = {
          environmentId: dependencies.engine.store.environmentId,
          projectId,
          tools: await withDelegateModelRequirement(
            sessionConversationToolCatalog()
              .filter(crewAllows)
              .filter(
                (tool) =>
                  !advisorCatalog || advisorCatalog.some((entry) => entry.action === tool.action),
              )
              .filter((tool) => agentToolAllowed(tool.action, role))
              .filter((tool) => quotaAllowsAgentAction(tool.action, agentCaps))
              .filter((tool) => mailAllowed || !isMailConversationTool(tool.action)),
            () => dependencies.conversationDelegation.delegateModelCount(boundPrincipal),
          ),
        };
      } else if (["tools.search", "tools.describe", "tools.status"].includes(action)) {
        const agentCaps = await dependencies.conversationDelegation
          .availableCapabilities?.(boundPrincipal)
          .catch(() => undefined);
        const tools = (advisorCatalog ?? managedMcpCatalog(undefined, true))
          .filter(crewAllows)
          .filter((tool) => agentToolAllowed(tool.action, role))
          .filter((tool) => quotaAllowsAgentAction(tool.action, agentCaps))
          .filter((tool) => mailAllowed || !isMailConversationTool(tool.action));
        const describeDelegate =
          action === "tools.describe" &&
          Array.isArray(args.ids) &&
          args.ids.includes("conversation:agents.delegate");
        request.result = managedDiscoveryResult(
          action,
          args,
          describeDelegate
            ? await withDelegateModelRequirement(tools, () =>
                dependencies.conversationDelegation.delegateModelCount(boundPrincipal),
              )
            : tools,
        );
      } else if (action === "machines.list") {
        const machines = await dependencies.conversationDesktop.call(
          action,
          args,
          project.cwd,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
        );
        // SSH device sources are machines this Host serves itself.
        request.result =
          (await readAgentDevicesEnabled(dependencies.engine.store)) &&
          dependencies.deviceHost.sources
            ? withSshMachines(machines, await dependencies.deviceHost.sources.machines())
            : machines;
      } else if (action === "devices.open") {
        // Compose existing device host + lease + desktop panel authorities across local,
        // SSH device source, and paired remote machines without widening permissions.
        const openInput: DeviceOpenInput = { ...args, show: true };
        if (args.machineId !== undefined) {
          const machineId = String(args.machineId);
          const relayDevice = (method: string, params: Record<string, unknown>) =>
            dependencies.conversationDesktop.call(
              method,
              { ...params, machineId },
              project.cwd,
              boundPrincipal,
              scopedDeviceAuthorized,
            );
          request.result = await runDeviceOpen(openInput, {
            start: () => relayDevice("devices.start", {}),
            list: async () =>
              (await relayDevice("devices.list", {})) as {
                devices: DeviceSummary[];
                errors?: ReadonlyArray<string | { message: string }>;
              },
            boot: async (deviceId) =>
              (await relayDevice("devices.boot", { deviceId })) as DeviceSummary,
            claim: async (deviceId, requestId) =>
              (await relayDevice("devices.control.claim", { deviceId, requestId })) as {
                deviceId: string;
                leaseId: string;
                expiresAt: number;
              },
            present: presentDevice,
          });
        } else {
          request.result = await runDeviceOpen(openInput, {
            start: async () => (await deviceCalls()).start(scopedDeviceEffect),
            list: async () => (await deviceCalls()).list(scopedDeviceEffect),
            boot: (deviceId) => dependencies.deviceHost.boot(deviceId, scopedDeviceEffect),
            claim: (deviceId, requestId) =>
              dependencies.deviceHost.control.claim(
                deviceId,
                conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
                requestId,
                scopedDeviceAuthorized,
              ),
            present: presentDevice,
          });
        }
      } else if (
        action.startsWith("ui.") ||
        action.startsWith("servers.") ||
        action === "terminals.list" ||
        action === "terminals.create" ||
        action === "terminals.close" ||
        action === "terminals.interrupt" ||
        action === "terminals.write" ||
        (action.startsWith("devices.") && args.machineId !== undefined)
        // `args.machineId` is gone for an SSH machine, so those calls never reach the desktop.
      )
        request.result = await dependencies.conversationDesktop.call(
          action,
          args,
          project.cwd,
          boundPrincipal,
          async () => !!(await dependencies.conversationAccess.principalForToken(request.token)),
          action === "servers.ssh.execute"
            ? async () =>
                (await dependencies.featureMeta(boundPrincipal.sessionId)).session.runtimeMode ===
                "full-access"
            : undefined,
        );
      else if (RUNTIME_LOG_CONVERSATION_ACTIONS.has(action))
        request.result = await callRuntimeLogAction(
          dependencies,
          request,
          action,
          args,
          boundPrincipal,
        );
      else if (action === "logs.monitors.list")
        request.result = dependencies.logMonitors.list(projectId);
      else if (action === "logs.monitors.start")
        request.result = await dependencies.logMonitors.start(projectId, args.url);
      else if (action === "logs.monitors.stop") {
        await dependencies.logMonitors.stop(projectId, String(args.id));
        request.result = { stopped: true };
      } else if (isDeviceRecordingTool(action))
        request.result = await deviceRecordingsOf(dependencies.engine).call(action, args, {
          scope: `session:${boundPrincipal.sessionId}`,
          agent: true,
        });
      else if (action === "devices.preflight")
        request.result = await (
          await deviceCalls()
        ).preflight(args.deviceId as string | undefined, scopedDeviceEffect);
      else if (action === "devices.preview")
        request.result = dependencies.devicePreviews.start(
          args as any,
          `${projectId}:${boundPrincipal.sessionId}`,
          scopedDeviceAuthorized,
          undefined,
          presentDevice,
        );
      else if (action === "devices.preview.status")
        request.result = await dependencies.devicePreviews.authorizedStatus(
          String(args.id),
          `${projectId}:${boundPrincipal.sessionId}`,
          args.includeFrame === true,
          scopedDeviceAuthorized,
        );
      else if (action === "devices.status")
        request.result = await (await deviceCalls()).status(scopedDeviceEffect);
      else if (action === "devices.list")
        request.result = await (await deviceCalls()).list(scopedDeviceEffect);
      else if (action === "devices.start")
        request.result = await (await deviceCalls()).start(scopedDeviceEffect);
      else if (action === "devices.boot")
        request.result = await dependencies.deviceHost.boot(
          String(args.deviceId),
          scopedDeviceEffect,
        );
      else if (action === "devices.capture")
        request.result = await dependencies.deviceHost.capture(
          String(args.deviceId),
          scopedDeviceEffect,
        );
      else if (action === "devices.control.status")
        request.result = await dependencies.deviceHost.control.status(String(args.deviceId));
      else if (action === "devices.control.claim")
        request.result = await dependencies.deviceHost.control.claim(
          String(args.deviceId),
          conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
          String(args.requestId),
          scopedDeviceAuthorized,
        );
      else if (action === "devices.control.release")
        request.result = await dependencies.deviceHost.control.release(
          String(args.deviceId),
          conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
          String(args.leaseId),
        );
      else if (action === "devices.control.renew")
        request.result = await dependencies.deviceHost.control.renew(
          String(args.deviceId),
          conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
          String(args.leaseId),
        );
      else if (action === "devices.inspect") {
        const id = String(args.deviceId),
          owner = conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
          lease = String(args.leaseId);
        await dependencies.deviceHost.control.assert(id, owner, lease);
        request.result = await dependencies.deviceHost.inspect(id, `${owner}:${lease}`, {
          authorized: async () => {
            if (!(await scopedDeviceAuthorized())) return false;
            try {
              await dependencies.deviceHost.control.assert(id, owner, lease);
              return true;
            } catch {
              return false;
            }
          },
        });
      } else if (action === "devices.action")
        request.result = await dependencies.deviceHost.control.execute(
          String(args.deviceId),
          conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
          String(args.leaseId),
          String(args.requestId),
          args.action,
          (track) =>
            dependencies.deviceHost.action(
              String(args.deviceId),
              args.action as DeviceAction,
              {
                track,
                authorized: async () => {
                  if (!(await scopedDeviceAuthorized())) return false;
                  try {
                    await dependencies.deviceHost.control.assert(
                      String(args.deviceId),
                      conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId),
                      String(args.leaseId),
                    );
                    return true;
                  } catch {
                    return false;
                  }
                },
              },
              `${conversationLeaseOwner(request.tokenHash, boundPrincipal.sessionId)}:${String(args.leaseId)}`,
            ),
        );
      else if (action === "browser.preview")
        request.result = await dependencies.conversationPreviews.run(
          (typeof args.requestId === "string"
            ? args
            : { ...args, requestId: randomUUID() }) as unknown as ConversationPreviewInput,
          { projectId, sessionId: boundPrincipal.sessionId, principalId: request.tokenHash },
          {
            autoShow: (await dependencies.sharedBrowser.profiles?.list())?.autoShow ?? true,
            authorize: async () => {
              if (!(await dependencies.conversationAccess.principalForToken(request.token)))
                throw new Error("Session authority revoked.");
            },
            browser: async (method, params) =>
              (await dependencies.sharedBrowser.recordings.dispatchForSession(
                method,
                { ...params, projectId, sessionId: boundPrincipal.sessionId },
                request.voiceBrowserOwner ?? request.token,
              )) as unknown as PreviewBrowserState,
            present: presentBrowser,
          },
        );
      else if (
        action === "browser.chromeRead" ||
        (action === "browser.download" && (args.origin !== undefined || args.linkId !== undefined))
      ) {
        if (
          request.voiceBrowserOwner ||
          args.leaseId !== undefined ||
          args.ref !== undefined ||
          args.documentId !== undefined
        )
          throw new Error("Chrome access requires a typed conversation and a single source.");
        const origin = browserOrigin(args.origin);
        const download = action === "browser.download";
        if (download && (typeof args.linkId !== "string" || !/^[a-f0-9]{64}$/.test(args.linkId)))
          throw new Error("Missing Chrome link ID.");
        const own = await dependencies.featureMeta(boundPrincipal.sessionId);
        if (own.projectId !== projectId)
          throw new Error("Conversation belongs to another project.");
        const root = download
          ? await resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session))
          : undefined;
        const input = { origin, ...(download ? { linkId: args.linkId, folder: root } : {}) };
        const operationHash = createHash("sha256")
          .update(JSON.stringify([boundPrincipal, action, input, randomUUID()]))
          .digest("hex");
        request.result = await chromeDocument(
          origin,
          scopedDeviceAuthorized,
          async () => {
            const decision = (await dependencies.conversationDesktop.call(
              "management.write.authorize",
              { operation: { action, input, operationHash }, requireOwnerApproval: true },
              project.cwd,
              boundPrincipal,
              scopedDeviceAuthorized,
            )) as { approved?: boolean; operationHash?: string } | null;
            return decision?.approved === true && decision.operationHash === operationHash;
          },
          download ? { root, linkId: String(args.linkId) } : {},
        );
      } else if (action.startsWith("browser.")) {
        const fileTransfer =
          (action === "browser.input" && args.kind === "upload") || action === "browser.download";
        // Page scripts and file transfers are for typed agent conversations only, never voice.
        if (request.voiceBrowserOwner && (fileTransfer || action === "browser.evaluate"))
          throw new Error(
            "Page scripts and file transfers are unavailable in voice conversations.",
          );
        let uploadRoot: string | undefined;
        if (fileTransfer) {
          // The root is the session's own execution folder, chosen by the Host and never by the caller.
          const own = await dependencies.featureMeta(boundPrincipal.sessionId);
          if (own.projectId !== projectId)
            throw new Error("Conversation belongs to another project.");
          uploadRoot = await resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session));
        }
        request.result = await dependencies.sharedBrowser.recordings.dispatchForSession(
          action,
          {
            ...args,
            projectId,
            sessionId: boundPrincipal.sessionId,
            ...(uploadRoot ? { uploadRoot } : {}),
            ...(action === "browser.download"
              ? { downloadAuthorized: scopedDeviceAuthorized }
              : {}),
          },
          request.voiceBrowserOwner ?? request.token,
        );
        if (
          action === "browser.open" &&
          (request.result as PreviewBrowserState).open &&
          (await dependencies.sharedBrowser.profiles?.list())?.autoShow
        ) {
          // Navigation already succeeded. A disconnected desktop must not make it retry.
          const panel = await presentBrowser().catch(() => undefined);
          request.result = {
            ...(request.result as object),
            panel: { open: !!visibleBrowserPanel(panel) },
          };
        }
        // Agents decide setup from real readiness, not from open:false.
        if (["browser.status", "browser.claim", "browser.release"].includes(action))
          request.result = await dependencies.browserRuntime.describe(request.result as object);
      } else if (action.startsWith("agents."))
        request.result = await dependencies.conversationDelegation.call(
          action,
          args,
          { sessionId: boundPrincipal.sessionId, projectId },
          (sessionId) => dependencies.localSessionReference(sessionId),
        );
      else if (action.startsWith("tasks.")) {
        const list = (await dependencies.tasks.list()).filter(
          (task) => task.projectId === projectId,
        );
        if (action === "tasks.create") {
          const own = (await dependencies.featureMeta(boundPrincipal.sessionId)).session;
          const configuration = normalizeConversationTaskConfiguration(
            args,
            String(args.taskId),
            projectId,
            await dependencies.tasks.list(),
          );
          const choices = conversationWorkChoices(args);
          request.result = await createWork(
            { store: dependencies.engine.store, tasks: dependencies.tasks },
            {
              id: String(args.taskId),
              projectId,
              request: String(args.prompt),
              title: String(args.title),
              source: { kind: "session", sessionId: boundPrincipal.sessionId },
              executor: choices.executor,
              helpers: choices.helpers,
              execution: {
                harness: own.harness,
                ...(workAttachments ? { attachments: workAttachments } : {}),
                providerAccountId: own.providerAccountId,
                model: own.model,
                modelSettings: own.modelSettings,
                runtimeMode: own.runtimeMode,
                // Use settings unless the owner asked for this session's own model.
                modelChoice: { kind: choices.useSessionModel ? "fixed" : "default" },
              },
              options: {
                ...configuration,
                status: args.status === "queued" ? "queued" : "todo",
              },
            },
            { requestId: String(args.taskId) },
          );
        } else if (action === "tasks.list") request.result = list;
        else {
          const task = list.find((task) => task.id === args.taskId);
          if (!task) throw new Error("Task is not in this project.");
          if (
            ![
              "tasks.get",
              "tasks.notes.read",
              "tasks.session.read",
              ...Object.keys(TASK_READ_TOOLS),
            ].includes(action) &&
            (task.sessionId === boundPrincipal.sessionId ||
              task.reviewer?.sessionId === boundPrincipal.sessionId)
          )
            throw new Error("An agent cannot change its own active task.");
          if (["tasks.delete", "tasks.transfer", "tasks.notes.resolve"].includes(action)) {
            if (task.updatedAt !== args.expectedUpdatedAt)
              throw new Error("Task changed; read it before changing it.");
            const destination =
              action === "tasks.transfer"
                ? await dependencies.engine.store.project(String(args.targetProjectId))
                : undefined;
            if (destination)
              await dependencies.tasks.validateTransfer(task.id, destination.id, task.updatedAt);
            if (
              action === "tasks.notes.resolve" &&
              !task.reviewNotes?.some((note) => note.id === args.noteId)
            )
              throw new Error("Review note not found.");
            const approvedTaskHash = createHash("sha256")
              .update(JSON.stringify(task))
              .digest("hex");
            const approved = (await dependencies.conversationDesktop.call(
              "tasks.write.authorize",
              {
                operation: {
                  action,
                  taskId: task.id,
                  title: scrubRuntimeLogText(task.title, 1000),
                  expectedUpdatedAt: task.updatedAt,
                  ...(destination
                    ? {
                        targetProjectId: destination.id,
                        targetProjectName: destination.name,
                      }
                    : {}),
                  ...(action === "tasks.notes.resolve"
                    ? {
                        noteId: args.noteId,
                        resolved: args.resolved,
                        note: scrubRuntimeLogText(
                          JSON.stringify(
                            task.reviewNotes?.find((note) => note.id === args.noteId) ?? null,
                          ),
                          4000,
                        ),
                      }
                    : {}),
                },
              },
              project.cwd,
              boundPrincipal,
              async () =>
                !!(await dependencies.conversationAccess.principalForToken(request.token)),
              // No owner exclusion covers task writes, so the session mode alone decides.
              async () =>
                (await dependencies.featureMeta(boundPrincipal.sessionId)).session.runtimeMode ===
                "full-access",
            )) as { approved?: boolean };
            if (
              !approved.approved ||
              !(await dependencies.conversationAccess.principalForToken(request.token))
            )
              throw new Error("Native owner approval required.");
            const latest = await dependencies.tasks.get(task.id);
            if (
              !latest ||
              latest.projectId !== projectId ||
              latest.updatedAt !== args.expectedUpdatedAt ||
              createHash("sha256").update(JSON.stringify(latest)).digest("hex") !== approvedTaskHash
            )
              throw new Error("Task changed during approval; read it again.");
            if (action === "tasks.delete") {
              await dependencies.tasks.delete(task.id, false, latest.updatedAt);
              request.result = { deleted: true };
            } else if (action === "tasks.transfer")
              request.result = await dependencies.tasks.transfer(
                task.id,
                String(args.targetProjectId),
                latest.updatedAt,
              );
            else
              request.result = await dependencies.tasks.resolveNote(
                task.id,
                args.noteId,
                args.resolved,
              );
          } else if (action === "tasks.get") request.result = task;
          else if (Object.hasOwn(TASK_READ_TOOLS, action))
            request.result = callConversationTaskRead(action, args, task, list);
          else if (action === "tasks.session.read") {
            const sessionId = args.role === "reviewer" ? task.reviewer?.sessionId : task.sessionId;
            if (!sessionId) throw new Error("This task has no session for the selected role.");
            const snapshot = await dependencies.featureSession(sessionId);
            if (snapshot.projectId !== projectId)
              throw new Error("Task session belongs to another project.");
            const limit = Number(args.limit ?? 20),
              after = Number(args.after ?? Math.max(0, snapshot.session.blocks.length - limit));
            const blocks = snapshot.session.blocks
              .slice(after, after + limit)
              .map((block) => scrubRuntimeLogText(JSON.stringify(block), 8192));
            request.result = {
              sessionId,
              status: snapshot.status,
              revision: snapshot.revision,
              totalBlocks: snapshot.session.blocks.length,
              blocks,
              next: after + blocks.length,
            };
          } else if (action === "tasks.start")
            request.result = await dependencies.tasks.startTask(task.id);
          else if (action === "tasks.retry") {
            if (task.status !== "blocked") throw new Error("Only blocked tasks can be retried.");
            request.result = await dependencies.tasks.move(task.id, "queued");
          } else if (action === "tasks.stop") {
            if (!["running", "verifying"].includes(task.status))
              throw new Error("Task is not running.");
            request.result = await dependencies.tasks.move(task.id, "blocked");
          } else if (action === "tasks.update") {
            if (
              args.title === undefined &&
              args.prompt === undefined &&
              args.dependsOn === undefined &&
              args.verifyCommand === undefined &&
              args.isolate === undefined
            )
              throw new Error(
                "Supply a title, prompt, dependencies, check command or isolate setting.",
              );
            const { status: _status, ...input } = task;
            request.result = await dependencies.tasks.save({
              ...input,
              ...normalizeConversationTaskConfiguration(
                args,
                task.id,
                projectId,
                await dependencies.tasks.list(),
              ),
              ...(args.title !== undefined ? { title: args.title } : {}),
              ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
            });
          } else if (action === "tasks.review.recheck")
            request.result = await dependencies.tasks.recheckReview(task.id);
          else request.result = await dependencies.tasks.readNotes(task.id, args.noteIds);
        }
      } else if (action.startsWith("devServers.")) {
        const projects = [{ id: project.id, name: project.name, path: project.cwd }];
        if (action === "devServers.list") {
          const allProjects = args.allProjects === true;
          const targetProjects = allProjects
            ? (await visibleProjects.list(0, 1000)).items.map((item) => ({
                id: item.projectId,
                name: item.name,
                path: item.cwd,
              }))
            : projects;
          const allowedIds = new Set(targetProjects.map((item) => item.id));
          const list = (await dependencies.devServers.handle(
            action,
            { ...(allProjects ? {} : { projectId }), refresh: args.refresh },
            targetProjects,
          )) as {
            servers: { projectId?: string }[];
          };
          const backgroundCommands = await listRunningBackgroundCommands(
            dependencies.engine.store,
            targetProjects,
          );
          request.result = {
            ...list,
            servers: list.servers.filter(
              (server) => !!server.projectId && allowedIds.has(server.projectId),
            ),
            backgroundCommands,
          };
        } else {
          let details: DevServerDetails | undefined;
          // A server the Host started has its project on record; proving it with a scan of every
          // process delayed each stop. openExternal still needs the current endpoints.
          if (
            action === "devServers.openExternal" ||
            (action !== "devServers.start" &&
              dependencies.devServers.managedProjectId(args.id) !== projectId)
          ) {
            details = (await dependencies.devServers.handle(
              "devServers.details",
              { ...args, projectId },
              projects,
            )) as DevServerDetails;
            if (details.server.projectId !== projectId)
              throw new Error(
                "Dev server belongs to another project or has no verified project association.",
              );
          }
          if (action === "devServers.openExternal") {
            const endpoint = details!.server.endpoints.find(
              (value) =>
                value.port === args.port &&
                (args.address === undefined || value.address === args.address),
            );
            if (!endpoint)
              throw new Error("The selected server is no longer listening on this port");
            request.result = await openDevServerBrowser(endpoint.url);
          } else {
            request.result = await dependencies.devServers.handle(
              action,
              { ...args, projectId, cwd: project.cwd },
              projects,
              undefined,
              { owner: `${projectId}\0${boundPrincipal.sessionId}` },
            );
            if (action === "devServers.logs") {
              const logs = request.result as { available: boolean; output: string };
              const clean = scrubRuntimeLogText(logs.output, Number.MAX_SAFE_INTEGER);
              const limit = Number(args.maxBytes ?? 32000);
              const bytes = Buffer.from(clean);
              request.result = {
                available: logs.available,
                output: bytes.subarray(Math.max(0, bytes.length - limit)).toString("utf8"),
                truncated: bytes.length > limit,
              };
            }
          }
        }
      } else if (action === "resources.read")
        request.result = {
          ...dependencies.diagnostics.read(`session:${boundPrincipal.sessionId}`),
          health:
            hostDegradedSince === undefined
              ? { state: "unknown" }
              : { state: "degraded", since: hostDegradedSince, reason: "unhandled-rejection" },
        };
      request.result = pageConversationListResult(action, originalArgs, request.result);
      await request.endResult(request.result, async () => {
        if (!(await scopedDeviceAuthorized())) throw new Error("Session authority revoked.");
        if (action === "devices.preview" || action === "devices.preview.status") {
          const original = dependencies.devicePreviews.resultAuthority(
            (request.result as { id: string }).id,
            `${projectId}:${boundPrincipal.sessionId}`,
          );
          if (!(await original())) throw new Error("Preview authority expired.");
        }
      });
      return;
    },
  );
}
