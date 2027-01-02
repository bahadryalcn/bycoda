import { NATIVE_DELIVERY_METHODS } from "../../src/shared/model/host-contracts/native-delivery";
import {
  DEVICE_LIFECYCLE_METHODS,
  MOBILE_DEVICE_PREVIEW_METHODS,
  NATIVE_DEVICE_METHODS,
} from "../../src/shared/model/host-contracts/native-devices";
import { NATIVE_SERVICE_UPLOAD_METHODS } from "../../src/shared/model/host-contracts/native-service-upload";
import { NATIVE_SERVICE_METHODS } from "../../src/shared/model/host-contracts/native-services";
import { NATIVE_WORKSPACE_METHODS } from "../../src/shared/model/host-contracts/native-workspaces";
import type { RemoteProvider } from "../../src/features/connections/model/protocol";
import { desktopHelperDomain } from "../desktop-helper-domain";
import { desktopControlDomain } from "../desktop/desktop-control-domain";
import { assistantRequestOperation } from "./rpc-assistant";
import { type HostDomainContext } from "../domains/context";
import { createHostDispatcher } from "../transport/dispatch";
import type { ServerBindings } from "./bindings";
import { createHostModelRoutingService } from "../model-routing/runtime";
import { catalogFactsDomain } from "../model-routing/catalog-facts";
import { createModelRoutingDomainService } from "../domains/model-routing/service";
import { createProviderDefaultsDomainService } from "../domains/provider-defaults/service";
import { providerDefaultsPorts } from "../provider-defaults/storage";
import { readUsageLimits } from "../usage/limits-report";
import { hostUsageLimitsDeps } from "./usage-limits-deps";
import { resolveBinary } from "./support";
import { clientMessageCommand } from "../sessions/client-message-id";
import { assertDomainAuthority } from "../domains/context";
import {
  askPhoneSideQuestion,
  changeSideThreads,
  readSideThreads,
  suggestPhoneMessage,
} from "../side-chat/rpc";
import { SubagentMessageParamsSchema } from "../../src/shared/model/host-contracts/subagent-message";
import { sendSubagentMessage } from "../sessions/subagent-message";
import { reportDraftPresence } from "../drafts/rpc";
import { createGroupLockService } from "../group-lock/rpc";
import { SecretInputListParamsSchema } from "../../src/shared/model/host-contracts/secrets-input";
import { voiceSocketOperations } from "../voice/voice-ws-operations";
import { sessionApprovalGrantsRpc } from "../approvals/session-approval-grants-rpc";
import { endOperatorOnStop, sessionOperatorRpc } from "../operator/operator-control";
import { hostMcpAppRequests } from "../mcp/hub/app-requests";
import { pullRequestsSocketOperations } from "./rpc-pull-requests";
import { sessionLayoutRpc } from "../session-folders/rpc";
export function createRegistryRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "localVoice"
    | "voiceCloud"
    | "voiceSetup"
    | "voiceCallSettings"
    | "voiceRelays"
    | "featureDirectory"
    | "accountPlatform"
    | "models"
    | "environmentService"
    | "projectsService"
    | "assistant"
    | "desktopControl"
    | "desktopHelper"
    | "nativeDeliveryService"
    | "nativeDevicesService"
    | "nativeServiceUploads"
    | "nativeServicesService"
    | "modelsService"
    | "nativeWorkspacesService"
    | "crewOperation"
    | "sessionService"
    | "commandService"
    | "queueOperation"
    | "sessionQueues"
    | "fileService"
    | "sprintsService"
    | "automationsService"
    | "devServersService"
    | "epicsService"
    | "workService"
    | "stewardsService"
    | "tasksService"
    | "notesService"
    | "gitService"
    | "terminalService"
    | "persistenceService"
    | "conversationDesktop"
    | "conversationDelegation"
    | "connections"
    | "desktop"
    | "sideThreads"
    | "mcpHub"
    | "pullRequests"
  >,
) {
  const modelRouting = createHostModelRoutingService({
    store: dependencies.engine.store,
    catalog: (waitFor, waitMs) =>
      dependencies.models(
        undefined,
        false,
        false,
        waitFor && { waitFor: waitFor as readonly RemoteProvider[], waitMs },
      ),
    readLimits: (target) =>
      readUsageLimits(hostUsageLimitsDeps(dependencies.engine.store.environmentId), target),
    command: async (provider) => (await resolveBinary[provider]()).path,
  });
  const modelRoutingService = createModelRoutingDomainService(modelRouting);
  const providerDefaultsService = createProviderDefaultsDomainService(
    providerDefaultsPorts(dependencies.engine.store),
  );
  const groupLockService = createGroupLockService({
    groupLock: () => dependencies.desktop.live.groupLock,
  });
  const catalogFactsService = catalogFactsDomain(dependencies.featureDirectory);
  const domainDispatcher = createHostDispatcher({
    environmentId: dependencies.engine.store.environmentId,
    environment: dependencies.environmentService,
    projects: dependencies.projectsService,
    operations: {
      ...voiceSocketOperations(dependencies),
      "assistant.request": assistantRequestOperation(dependencies),
      "desktop.request": desktopControlDomain(
        dependencies.desktopControl,
        dependencies.engine.store,
      ),
      "desktop.helper.request": desktopHelperDomain(
        dependencies.desktopHelper,
        dependencies.engine.store,
      ),
      ...Object.fromEntries(
        NATIVE_DELIVERY_METHODS.map((method) => [
          method,
          (params: Record<string, unknown>, context: HostDomainContext) =>
            dependencies.nativeDeliveryService.call(method, params, context),
        ]),
      ),
      ...Object.fromEntries(
        [
          ...NATIVE_DEVICE_METHODS,
          ...DEVICE_LIFECYCLE_METHODS,
          ...MOBILE_DEVICE_PREVIEW_METHODS,
        ].map((method) => [
          method,
          (params: Record<string, unknown>, context: HostDomainContext) =>
            dependencies.nativeDevicesService.call(method, params, context),
        ]),
      ),
      ...Object.fromEntries(
        NATIVE_SERVICE_UPLOAD_METHODS.map((method) => [
          method,
          (params: Record<string, unknown>, context: HostDomainContext) =>
            dependencies.nativeServiceUploads.call(method, params, context),
        ]),
      ),
      ...Object.fromEntries(
        NATIVE_SERVICE_METHODS.map((method) => [
          method,
          (params: Record<string, unknown>, context: HostDomainContext) =>
            dependencies.nativeServicesService.call(method, params, context),
        ]),
      ),
      "models.list": dependencies.modelsService.list,
      "modelRouting.get": modelRoutingService.get,
      "modelRouting.save": modelRoutingService.save,
      "providerDefaults.get": providerDefaultsService.get,
      "providerDefaults.save": providerDefaultsService.save,
      "modelRouting.status": modelRoutingService.status,
      "modelRouting.resolve": modelRoutingService.resolve,
      "modelRouting.catalogFacts": catalogFactsService.catalogFacts,
      ...Object.fromEntries(
        NATIVE_WORKSPACE_METHODS.map((method) => [
          method,
          (params: Record<string, unknown>, context: HostDomainContext) =>
            dependencies.nativeWorkspacesService.call(method, params, context),
        ]),
      ),
      "crews.active.list": dependencies.crewOperation("crews.active.list"),
      "crews.member.ask": dependencies.crewOperation("crews.member.ask"),
      "crews.list": dependencies.crewOperation("crews.list"),
      "crews.schema": dependencies.crewOperation("crews.schema"),
      "crews.inspect": dependencies.crewOperation("crews.inspect"),
      "crews.save": dependencies.crewOperation("crews.save"),
      "crews.delete": dependencies.crewOperation("crews.delete"),
      "crews.deleteRun": dependencies.crewOperation("crews.deleteRun"),
      "crews.agent.save": dependencies.crewOperation("crews.agent.save"),
      "crews.agent.delete": dependencies.crewOperation("crews.agent.delete"),
      "crews.agent.group.update": dependencies.crewOperation("crews.agent.group.update"),
      "crews.start": dependencies.crewOperation("crews.start"),
      "crews.get": dependencies.crewOperation("crews.get"),
      "crews.assign": dependencies.crewOperation("crews.assign"),
      "crews.request": dependencies.crewOperation("crews.request"),
      "crews.resolve": dependencies.crewOperation("crews.resolve"),
      "crews.respond": dependencies.crewOperation("crews.respond"),
      "crews.answer": dependencies.crewOperation("crews.answer"),
      "crews.pause": dependencies.crewOperation("crews.pause"),
      "crews.stop": dependencies.crewOperation("crews.stop"),
      "crews.resume": dependencies.crewOperation("crews.resume"),
      "crews.accept": dependencies.crewOperation("crews.accept"),
      "crews.finish": dependencies.crewOperation("crews.finish"),
      "sessions.list": dependencies.sessionService.list,
      "sessions.page": dependencies.sessionService.page,
      "sessions.sync": dependencies.sessionService.sync,
      "sessions.get": dependencies.sessionService.get,
      "sessions.approvalGrants.list": (params, context) =>
        sessionApprovalGrantsRpc(dependencies.engine, params, context),
      "sessions.approvalGrants.revoke": (params, context) =>
        sessionApprovalGrantsRpc(dependencies.engine, params, context, true),
      "sessions.operator.get": (params, context) =>
        sessionOperatorRpc.get(dependencies.engine.store, params, context),
      "sessions.operator.end": (params, context) =>
        sessionOperatorRpc.end(dependencies.engine.store, params, context),
      "sessions.operator.prepare": (params, context) =>
        sessionOperatorRpc.prepare(dependencies.engine.store, params, context),
      "sessions.block": dependencies.sessionService.block,
      "sessions.inlineVisual": dependencies.sessionService.inlineVisual,
      "sessions.mcpApp.callTool": (params, context) =>
        hostMcpAppRequests(dependencies).callTool(params, context),
      "sessions.mcpApp.readResource": (params, context) =>
        hostMcpAppRequests(dependencies).readResource(params, context),
      "sessions.mcpApp.modelContext": (params, context) =>
        hostMcpAppRequests(dependencies).modelContext(params, context),
      "sessions.workedTime": dependencies.sessionService.workedTime,
      "sessions.syncChunk": dependencies.sessionService.syncChunk,
      "commands.status": dependencies.commandService.status,
      "commands.dispatch": async (params, context) => {
        await endOperatorOnStop(dependencies.engine.store, params, context);
        return dependencies.commandService.dispatch(clientMessageCommand(params), context);
      },
      "sessions.sideThreads.read": (params, context) =>
        readSideThreads(dependencies.sideThreads, params, context),
      "sessions.sideThreads.change": (params, context) =>
        changeSideThreads(dependencies.sideThreads, params, context),
      "sessions.sideQuestion": (params, context) =>
        askPhoneSideQuestion(dependencies.sideThreads, params, context),
      "sessions.messageSuggestion": (params, context) =>
        suggestPhoneMessage(dependencies.sideThreads, params, context),
      "sessions.subagentMessage": (params, context) =>
        sendSubagentMessage(SubagentMessageParamsSchema.parse(params), {
          engine: dependencies.engine,
          queues: dependencies.sessionQueues,
          authorize: () => assertDomainAuthority(context),
        }),
      "secrets.input.list": async (params, context) => {
        await assertDomainAuthority(context);
        return dependencies.conversationDesktop.secretInputs(
          SecretInputListParamsSchema.parse(params).sessionId,
          context.authorized,
        );
      },
      "drafts.presence.report": (params, context) =>
        reportDraftPresence(
          dependencies.engine.store,
          dependencies.accountPlatform.drafts,
          params,
          context,
        ),
      "projects.groups.unlock": groupLockService.unlock,
      "projects.groups.authorizeHidden": groupLockService.authorizeHidden,
      "projects.groups.lock": groupLockService.lock,
      "projects.groups.setHidden": groupLockService.setHidden,
      "secrets.input.answer": async (params, context) => {
        await assertDomainAuthority(context);
        return dependencies.conversationDesktop.answerSecretInput(params, context.authorized);
      },
      "sessions.queue.get": dependencies.queueOperation("get"),
      "sessions.queue.change": dependencies.queueOperation("change"),
      "sessions.queue.claim": dependencies.queueOperation("claim"),
      "sessions.queue.finish": dependencies.queueOperation("finish"),
      "sessions.queue.release": dependencies.queueOperation("release"),
      "sessions.queue.lease": dependencies.queueOperation("lease"),
      "files.read": dependencies.fileService.read,
      "files.list": dependencies.fileService.list,
      "files.index": dependencies.fileService.index,
      "files.search": dependencies.fileService.search,
      "files.searchContent": dependencies.fileService.searchContent,
      "files.create": dependencies.fileService.create,
      "files.write": dependencies.fileService.write,
      "sprints.list": dependencies.sprintsService.list,
      "sprints.get": dependencies.sprintsService.get,
      "sprints.create": dependencies.sprintsService.create,
      "sprints.update": dependencies.sprintsService.update,
      "sprints.start": dependencies.sprintsService.start,
      "sprints.complete": dependencies.sprintsService.complete,
      "sprints.archive": dependencies.sprintsService.archive,
      "sprints.plan": dependencies.sprintsService.plan,
      "sprints.report": dependencies.sprintsService.report,
      "sprints.ingest": dependencies.sprintsService.ingest,
      "sprints.epicContext": dependencies.sprintsService.setEpicContext,
      "automations.list": dependencies.automationsService.list,
      "automations.preview": dependencies.automationsService.preview,
      "automations.propose": dependencies.automationsService.propose,
      "automations.save": dependencies.automationsService.save,
      "automations.delete": dependencies.automationsService.delete,
      "automations.runs": dependencies.automationsService.runs,
      "automations.runNow": dependencies.automationsService.runNow,
      "automations.decide": dependencies.automationsService.decide,
      "devServers.linkTarget": dependencies.devServersService.linkTarget,
      "devServers.tunnelAccess": dependencies.devServersService.tunnelAccess,
      "devServers.setTunnelAccess": dependencies.devServersService.setTunnelAccess,
      "devServers.list": dependencies.devServersService.list,
      "devServers.details": dependencies.devServersService.details,
      "devServers.start": dependencies.devServersService.start,
      "devServers.stop": dependencies.devServersService.stop,
      "devServers.kill": dependencies.devServersService.kill,
      "devServers.restart": dependencies.devServersService.restart,
      "devServers.logs": dependencies.devServersService.logs,
      "devServers.openExternal": dependencies.devServersService.openExternal,
      "epics.list": dependencies.epicsService.list,
      "epics.create": dependencies.epicsService.create,
      "epics.finalReview.recheck": dependencies.epicsService.recheckFinalReview,
      "epics.approve": dependencies.epicsService.approve,
      "epics.update": dependencies.epicsService.update,
      "epics.replan": dependencies.epicsService.replan,
      "epics.cancel": dependencies.epicsService.cancel,
      "epics.delete": dependencies.epicsService.delete,
      "work.compose": dependencies.workService.compose,
      "work.forSession": dependencies.workService.forSession,
      "automations.stopRun": dependencies.automationsService.stopRun,
      "stewards.list": dependencies.stewardsService.list,
      "stewards.save": dependencies.stewardsService.save,
      "stewards.delete": dependencies.stewardsService.delete,
      "stewards.runNow": dependencies.stewardsService.runNow,
      "stewards.decline": dependencies.stewardsService.decline,
      "tasks.snapshotWithCursor": dependencies.tasksService.snapshotWithCursor,
      "tasks.events": dependencies.tasksService.events,
      "tasks.list": dependencies.tasksService.list,
      "tasks.save": dependencies.tasksService.save,
      "tasks.move": dependencies.tasksService.move,
      "tasks.start": dependencies.tasksService.start,
      "tasks.reorder": dependencies.tasksService.reorder,
      "tasks.retarget": dependencies.tasksService.retarget,
      "tasks.review.recheck": dependencies.tasksService.recheckReview,
      "tasks.finishWithFindings": dependencies.tasksService.finishWithFindings,
      "tasks.notes.read": dependencies.tasksService.readNotes,
      "tasks.notes.resolve": dependencies.tasksService.resolveNote,
      "tasks.delete": dependencies.tasksService.delete,
      "tasks.preflight": dependencies.tasksService.preflight,
      "tasks.helpers": dependencies.tasksService.helpers,
      "tasks.evaluation.save": dependencies.tasksService.recordEvaluation,
      "projects.directory": dependencies.projectsService.directory,
      ...sessionLayoutRpc(dependencies),
      "projects.icons": dependencies.projectsService.icons,
      "projects.browse": dependencies.projectsService.browse,
      "projects.createDirectory": dependencies.projectsService.createDirectory,
      "projects.open": dependencies.projectsService.open,
      "projects.clone": dependencies.projectsService.clone,
      "projects.clone.progress": dependencies.projectsService.cloneProgress,
      "projects.clone.start": dependencies.projectsService.cloneStart,
      "projects.clone.status": dependencies.projectsService.cloneStatus,
      "projects.clone.cancel": dependencies.projectsService.cloneCancel,
      "notes.list": dependencies.notesService.list,
      "notes.get": dependencies.notesService.get,
      "notes.upsert": dependencies.notesService.upsert,
      "notes.delete": dependencies.notesService.delete,
      "git.diff": dependencies.gitService.diff,
      "git.branches": dependencies.gitService.branches,
      "git.switch": dependencies.gitService.switch,
      "git.createBranch": dependencies.gitService.createBranch,
      "git.worktrees": dependencies.gitService.worktrees,
      "git.worktreeCreate": dependencies.gitService.worktreeCreate,
      "git.index": dependencies.gitService.index,
      "git.generateText": dependencies.gitService.generateText,
      "git.fileDiff": dependencies.gitService.fileDiff,
      "git.action": dependencies.gitService.action,
      "terminals.list": dependencies.terminalService.list,
      "terminals.create": dependencies.terminalService.create,
      "terminals.read": dependencies.terminalService.read,
      "terminals.write": dependencies.terminalService.write,
      "terminals.resize": dependencies.terminalService.resize,
      "terminals.interrupt": dependencies.terminalService.interrupt,
      "terminals.close": dependencies.terminalService.close,
      "environment.persistence.status": dependencies.persistenceService.status,
      "environment.persistence.recover": dependencies.persistenceService.recover,
      ...pullRequestsSocketOperations(dependencies.pullRequests),
    },
  });
  return { domainDispatcher };
}
