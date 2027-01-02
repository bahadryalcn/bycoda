import { elapsedSince } from "../../src/shared/lib/time/timestamps";
import {
  currentRequestTrace,
  heldPollWaitMs,
  slowRequestFields,
  type RequestTrace,
} from "../diagnostics/request-trace";
import { HARNESS_COMMAND_METHOD } from "../../src/shared/model/host-contracts/harness-command";
import { HOST_USAGE_LEDGER_QUERY_METHOD } from "../../src/shared/model/host-contracts/usage-ledger";
import { WORKSPACE_COMMANDS } from "../workspaces/workspace-commands";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { handleApprovalsRpc } from "./rpc-approvals";
import { handleAppearanceRpc } from "./rpc-appearance";
import { handleAssistantRpc } from "./rpc-assistant";
import { handleAssistantBuilderRpc } from "./rpc-assistant-builder";
import { handleBrowserRpc } from "./rpc-browser";
import { handleConversationRpc } from "./rpc-conversation";
import { handleCrewsRpc } from "./rpc-crews";
import { handleModelRoutingRpc } from "./rpc-model-routing";
import { handleProviderDefaultsRpc } from "./rpc-provider-defaults";
import { handleDesktopRpc } from "./rpc-desktop";
import { handleDevelopmentRpc } from "./rpc-development";
import { handleDevicesRpc } from "./rpc-devices";
import { handleEnvironmentRpc } from "./rpc-environment";
import { handleFilesRpc } from "./rpc-files";
import { handleGitRpc } from "./rpc-git";
import { handleInboxRpc } from "./rpc-inbox";
import { handleNativeRpc } from "./rpc-native";
import { handleNotesRpc } from "./rpc-notes";
import { handleProjectsRpc } from "./rpc-projects";
import { handleGithubWorkItemsRpc } from "../work-items/github";
import { handleProvidersRpc } from "./rpc-providers";
import { handleResourcesRpc } from "./rpc-resources";
import { handleRuntimeLogsRpc } from "./rpc-runtime-logs";
import { handleSessionsRpc } from "./rpc-sessions";
import { handleDraftPresenceRpc } from "../drafts/rpc";
import { DESKTOP_RECORD_METHODS, handleDesktopRecordsRpc } from "./rpc-desktop-records";
import { HARNESS_COMMAND_METHODS, handleHarnessCommandRpc } from "./rpc-harness-command";
import { SINGLE_OWNER_METHODS, handleSingleOwnerRpc } from "./rpc-single-owner";
import { handleGroupLockRpc } from "../group-lock/rpc";
import { handleTasksRpc } from "./rpc-tasks";
import { handleTerminalsRpc } from "./rpc-terminals";
import { handlePullRequestsRpc, PULL_REQUESTS_OWNER_METHODS } from "./rpc-pull-requests";
import { handleUsageRpc } from "./rpc-usage";
import { SESSION_ROW_EXTRAS_METHOD } from "../../src/shared/model/host-contracts/session-row-extras";
import { handleActivityOwnerRpc, handleSessionLifecycleRpc } from "./rpc-account-platform";
import { handleDecisionModelsRpc } from "./rpc-decision-models";
import { handleLiveStreamRpc } from "./rpc-live-stream";
import { handleStudioRpc, STUDIO_OWNER_RPC_METHODS } from "./rpc-studio";
import { handleSecretsOwnerRpc, handleSecretInputRpc } from "./rpc-secrets";
import { handleConnectionsRpc } from "./rpc-connections";
import { handleVoiceRpc } from "./rpc-voice";
import { handlePushRpc } from "./rpc-push";
import { handleWorkspacesRpc } from "./rpc-workspaces";
import { handleDiagnosticsLogsRpc } from "./rpc-diagnostics";
import { handleOllamaRpc } from "./rpc-ollama";
import { createHash } from "node:crypto";
import type { DiagnosticLogFields } from "@bycoda/account-contracts";
import { createLogger } from "../diagnostics/logger";
import {
  HostDomainAuthorizationError,
  HostDomainOutcomeError,
  HostDomainRefusalError,
} from "../domains/context";
import { SessionReadError } from "../domains/sessions/read-errors";
import { ProviderBinaryUnavailableError } from "../process";

const rpcLog = createLogger("host.rpc");
const SLOW_RPC_MS = 2_000;
/** External provider quota/limit queries regularly take 2.5–4.5 s over provider APIs/CLIs. */
const EXTERNAL_SLOW_RPC_MS = 10_000;
const EXTERNAL_SLOW_METHODS = new Set(["usage.quota.read", "usage.limits.read"]);
/**
 * Time a method may take before it counts as slow. A held poll is entitled to the wait the
 * Host really holds it for. A method that runs an owner command or an assistant turn lasts
 * as long as that work, which has its own deadline, so it is never reported. External provider
 * quota reads use a higher threshold so routine network round-trips do not flood slow-call logs.
 * Every other method, including the `sessions.desktopLive` heartbeat, gets SLOW_RPC_MS alone.
 */
export function slowRpcThresholdMs(method: string, params: Record<string, unknown>): number {
  if (method === "workspace.run" || method === "assistant.request") return Infinity;
  if (EXTERNAL_SLOW_METHODS.has(method)) return EXTERNAL_SLOW_RPC_MS;
  return SLOW_RPC_MS + heldPollWaitMs(method, params);
}

/** Stage fields once the whole request, queueing before the handler included, is slow. */
function tracedSlowFields(
  trace: RequestTrace | undefined,
  method: string,
  params: Record<string, unknown>,
  at: number,
) {
  if (!trace) return undefined;
  const thresholdMs = slowRpcThresholdMs(method, params);
  if (elapsedSince(trace.receivedAt, at) < thresholdMs) return undefined;
  return slowRequestFields(trace, {
    thresholdMs,
    heldWaitMs: heldPollWaitMs(method, params),
    at,
  });
}

/**
 * Server-side backstop for an owner call that never settles. Each value outlasts the desktop
 * client's own deadline for the method (`rpc_timeout` in `src-tauri/src/remote.rs`) by 30 s,
 * so a healthy call is never cut before its caller gives up. Held polls end at their 10 s cap.
 */
const RPC_DEADLINE_MS = 120_000;
const GIT_MUTATION_DEADLINE_MS = 480_000;
const LONG_RPC_DEADLINE_MS: Record<string, number> = {
  "git.action": 640_000,
  "git.switch": GIT_MUTATION_DEADLINE_MS,
  "git.createBranch": GIT_MUTATION_DEADLINE_MS,
  "git.worktreeCreate": GIT_MUTATION_DEADLINE_MS,
  "git.worktreeRemovalReview": GIT_MUTATION_DEADLINE_MS,
  "git.worktreeRemove": GIT_MUTATION_DEADLINE_MS,
  "workspaces.prepare": GIT_MUTATION_DEADLINE_MS,
  "workspaces.renameBranch": GIT_MUTATION_DEADLINE_MS,
  "workspaces.close": GIT_MUTATION_DEADLINE_MS,
  "workspaces.finish": GIT_MUTATION_DEADLINE_MS,
  "workspaces.cleanup.plan": GIT_MUTATION_DEADLINE_MS,
  "workspaces.cleanup.status": GIT_MUTATION_DEADLINE_MS,
  "workspaces.cleanup.apply": GIT_MUTATION_DEADLINE_MS,
  "git.generateText": 160_000,
  "sessions.sideQuestion": 190_000,
  "voice.local.start": 210_000,
  "devices.action": 210_000,
  "devices.capture": 220_000,
  "devices.boot": 270_000,
  // Connecting probes, uploads and starts the remote runner: up to about 130 s of ssh deadlines.
  "devices.sources.connect": 200_000,
  "devices.recording.start": 120_000,
  "devices.recording.stop": 150_000,
  "appearance.backgroundSuggestions": 140_000,
  "decisionModels.local.start": 135_000,
  "decisionModels.sources.test": 135_000,
  "assistant.builder.avatarGenerate": 280_000,
  "projects.clone": 660_000,
  "browser.setup": 1_260_000,
  "devices.setup": 1_260_000,
  "bykit.update.install": 240_000,
  generic_acp_install: 375_000,
};
/** `harness.command` runs quick probes and, as `update.run`, a provider's own updater. */
const HARNESS_UPDATE_DEADLINE_MS = 1_860_000;
/** Owner commands and assistant turns carry their own deadline, so the dispatcher adds none. */
export function ownerRpcDeadlineMs(method: string, params: Record<string, unknown>): number {
  if (slowRpcThresholdMs(method, params) === Infinity) return Infinity;
  if (method === HARNESS_COMMAND_METHOD && params.command === "update.run")
    return HARNESS_UPDATE_DEADLINE_MS;
  return Object.hasOwn(LONG_RPC_DEADLINE_MS, method)
    ? LONG_RPC_DEADLINE_MS[method]!
    : RPC_DEADLINE_MS;
}

/** The dispatcher stopped waiting; the handler may still finish, so the outcome is unknown. */
export class OwnerRpcDeadlineError extends HostDomainOutcomeError {
  readonly code = "HOST_RPC_DEADLINE";
  constructor(method: string, ms: number) {
    super(`Host did not answer ${method} within ${Math.round(ms / 1000)} s.`, "unknown");
    this.name = "OwnerRpcDeadlineError";
  }
}

/**
 * The Host began shutting down while the call was in flight. The HTTP layer aborts every
 * live request signal with this reason; the dispatcher gives the handler
 * `HOST_STOP_GRACE_MS` to settle and then answers 503 so the shutdown drain is not held.
 */
export class HostStoppingError extends HostDomainOutcomeError {
  readonly code = "HOST_STOPPING";
  constructor() {
    super("Host is stopping.", "unknown");
    this.name = "HostStoppingError";
  }
}
export const HOST_STOP_GRACE_MS = 2_000;

export class OwnerRpcCancelledError extends Error {
  readonly code = "REQUEST_CANCELLED";

  constructor() {
    super("Request cancelled");
    this.name = "OwnerRpcCancelledError";
  }
}

/**
 * Settles with the handler, or rejects when the request signal aborts: on the deadline with
 * `OwnerRpcDeadlineError`, on a client disconnect with a cancellation, on Host shutdown with
 * `HostStoppingError` once the stop grace has passed. Either way the HTTP request leaves the
 * drain set instead of waiting on a handler that never settles.
 */
function untilAborted(
  work: Promise<void>,
  signal: AbortSignal,
  method: string,
  deadlineMs: number,
): Promise<void> {
  const reason = () =>
    signal.reason instanceof HostStoppingError
      ? signal.reason
      : signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
        ? new OwnerRpcDeadlineError(method, deadlineMs)
        : new OwnerRpcCancelledError();
  work.catch(() => undefined);
  return new Promise<void>((resolve, reject) => {
    let grace: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      if (!(signal.reason instanceof HostStoppingError)) reject(reason());
      else grace = setTimeout(() => reject(reason()), HOST_STOP_GRACE_MS);
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(grace);
      signal.removeEventListener("abort", abort);
    });
  });
}

/** Client-supplied identifiers reach the log only when they look like identifiers. */
const correlationId = (value: unknown): string | number | undefined =>
  (typeof value === "string" && /^[\w.:-]{1,128}$/.test(value)) || Number.isSafeInteger(value)
    ? (value as string | number)
    : undefined;
/** Classes whose message is fixed program text or a domain outcome already safe for clients. */
const SAFE_MESSAGE_ERRORS = [
  HostDomainAuthorizationError,
  HostDomainOutcomeError,
  SessionReadError,
];
/**
 * What a failed call may log. Params, results and arbitrary error messages can hold prompts,
 * paths or credentials, so an unlisted error contributes only a fingerprint of its message:
 * identical failures share it and can be correlated without the text.
 */
export function rpcFailureFields(
  error: unknown,
  request: Pick<OwnerRpcRequest, "input" | "params">,
): DiagnosticLogFields {
  const detail = (error ?? {}) as { code?: unknown; category?: unknown; kind?: unknown };
  const text = error instanceof Error ? error.message : undefined;
  const safe = SAFE_MESSAGE_ERRORS.some((type) => error instanceof type);
  return {
    method: String(request.input.method),
    workspaceCommand:
      request.input.method === "workspace.run"
        ? WORKSPACE_COMMANDS.find((command) => command === request.params.command)
        : undefined,
    id: correlationId(request.input.id),
    commandId:
      handlers[String(request.input.method)] === handleConnectionsRpc
        ? undefined
        : correlationId(request.params.commandId),
    error: error instanceof Error ? error.name : "UnknownError",
    code:
      typeof detail.code === "string" || typeof detail.code === "number" ? detail.code : undefined,
    category: typeof detail.category === "string" ? detail.category : undefined,
    kind: error instanceof SessionReadError ? error.kind : undefined,
    message: safe ? text : undefined,
    fingerprint:
      safe || text === undefined
        ? undefined
        : createHash("sha256").update(text).digest("hex").slice(0, 12),
  };
}

/**
 * A runtime or system fault (a programming error, or a failed fs/socket call that carries
 * `syscall`) describes the Host, not the request. Its message can hold paths or SQL text, so the
 * HTTP layer answers 500 with a generic message instead of 400 with the raw text.
 */
export function isInternalFailure(error: unknown): boolean {
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError)
    return true;
  return error instanceof Error && typeof (error as { syscall?: unknown }).syscall === "string";
}
import { handleWorktreesRpc } from "./rpc-worktrees";
type Dependencies = Pick<
  ServerBindings,
  | "engine"
  | "featureDirectory"
  | "pullRequests"
  | "managedWorkspaces"
  | "workspaceForOwnerRpc"
  | "withWorkspaceOwner"
  | "managed"
  | "tasks"
  | "workspaceOwnerDeviceId"
  | "featureClaims"
  | "nativeWorkspacesService"
  | "nativeDeliveryService"
  | "nativeServiceUploads"
  | "nativeServicesService"
  | "inHost"
  | "sessionService"
  | "startWorkspaceActivity"
  | "desktop"
  | "remoteActivity"
  | "invalidateSessionCopies"
  | "invalidateModelCatalog"
  | "sessionQueues"
  | "commandService"
  | "withinBeat"
  | "providerInbox"
  | "hostNotes"
  | "composerDrafts"
  | "assistantDraftBackups"
  | "editorDrafts"
  | "sessionSearch"
  | "sessionFeed"
  | "orchestrationRuns"
  | "sideThreads"
  | "sessionImport"
  | "harnessCommands"
  | "sessionReminders"
  | "desktopImport"
  | "queueDrainer"
  | "queueSessionKnown"
  | "hostRuns"
  | "sessionQueueService"
  | "attachmentOwnership"
  | "transcriptImageGrants"
  | "imagePreviews"
  | "attachmentUploadGrants"
  | "readSessionView"
  | "bindQuestionUpload"
  | "workspacePolicy"
  | "projectsService"
  | "scopedDesktopCall"
  | "terminalService"
  | "terminals"
  | "desktopSigningSecret"
  | "desktopControl"
  | "desktopHelper"
  | "assistant"
  | "logMonitors"
  | "refreshLogSources"
  | "featureMeta"
  | "runtimeLogs"
  | "terminalLogs"
  | "devServersService"
  | "diagnostics"
  | "bykitUpdater"
  | "mcpHub"
  | "browserRuntime"
  | "sharedBrowser"
  | "environmentService"
  | "persistenceService"
  | "voiceCloud"
  | "localVoice"
  | "voiceSetup"
  | "voiceCallSettings"
  | "connections"
  | "voiceRelays"
  | "pushDevices"
  | "pushNotifications"
  | "approvals"
  | "conversationDesktop"
  | "conversationDelegation"
  | "providers"
  | "genericAcp"
  | "catalogs"
  | "modelsService"
  | "handoffHistory"
  | "nativeDevicesService"
  | "deviceHost"
  | "mobilePairing"
  | "mobileLan"
  | "mobileTailnet"
  | "desktopTls"
  | "lanDiscovery"
  | "nearbyRequests"
  | "tunnels"
  | "tunnelIngress"
  | "workspace"
  | "conversationPreviews"
  | "heldPolls"
  | "remoteChanges"
  | "sessionSourceEpoch"
  | "projectChangeSnapshot"
  | "taskChangeEtag"
  | "gitWatches"
  | "notesService"
  | "projectSessionList"
  | "projectSessionTree"
  | "epics"
  | "automations"
  | "social"
  | "automationsService"
  | "sprintsService"
  | "tasksService"
  | "epicsService"
  | "workService"
  | "stewardsService"
  | "crewsService"
  | "gitService"
  | "fileService"
  | "decisionModels"
  | "liveStream"
  | "conversationSecrets"
  | "accountPlatform"
> &
  Partial<Pick<ServerBindings, "studio">>;
const handlers: Record<
  string,
  (dependencies: Dependencies, request: OwnerRpcRequest) => Promise<void>
> = {
  "workspaces.prepare": handleWorkspacesRpc,
  "workspaces.prepare.status": handleWorkspacesRpc,
  "workspaces.prepare.cancel": handleWorkspacesRpc,
  "workspaces.renameBranch": handleWorkspacesRpc,
  "workspaces.list": handleWorkspacesRpc,
  "workspaces.get": handleWorkspacesRpc,
  "workspaces.exactGitRewind.get": handleWorkspacesRpc,
  "workspaces.exactGitRewind.set": handleWorkspacesRpc,
  "workspaces.pin": handleWorkspacesRpc,
  "workspaces.delivery.review": handleWorkspacesRpc,
  "workspaces.delivery.merge": handleWorkspacesRpc,
  "workspaces.delivery.publish": handleWorkspacesRpc,
  "workspaces.delivery.publish.abandon": handleWorkspacesRpc,
  "workspaces.storage.status": handleWorkspacesRpc,
  "workspaces.bootstrap.prepare": handleWorkspacesRpc,
  "workspaces.bootstrap.status": handleWorkspacesRpc,
  "workspaces.bootstrap.cancel": handleWorkspacesRpc,
  "workspaces.activities.start": handleWorkspacesRpc,
  "workspaces.activities.stop": handleWorkspacesRpc,
  "workspaces.activities.list": handleWorkspacesRpc,
  "workspaces.resume": handleWorkspacesRpc,
  "workspaces.finish": handleWorkspacesRpc,
  "workspaces.close": handleWorkspacesRpc,
  "workspaces.featureClaims.list": handleWorkspacesRpc,
  "workspaces.featureClaims.acquire": handleWorkspacesRpc,
  "workspaces.featureClaims.release": handleWorkspacesRpc,
  "native.turn.begin": handleNativeRpc,
  "native.turn.end": handleNativeRpc,
  "native.activity.start": handleNativeRpc,
  "native.activity.end": handleNativeRpc,
  "native.buffers.update": handleNativeRpc,
  "native.buffers.heartbeat": handleNativeRpc,
  "native.buffers.retire": handleNativeRpc,
  "native.buffers.reconcile": handleNativeRpc,
  "native.rewind.plan": handleNativeRpc,
  "native.rewind.prepare": handleNativeRpc,
  "native.rewind.apply": handleNativeRpc,
  "native.rewind.status": handleNativeRpc,
  "native.rewind.lookup": handleNativeRpc,
  "native.rewind.cancelPreparation": handleNativeRpc,
  "native.rewind.ack": handleNativeRpc,
  "workspaces.cleanup.plan": handleNativeRpc,
  "workspaces.cleanup.apply": handleNativeRpc,
  "workspaces.cleanup.status": handleNativeRpc,
  "native.delivery.epochs.open": handleNativeRpc,
  "native.delivery.epochs.status": handleNativeRpc,
  "native.delivery.epochs.compact": handleNativeRpc,
  "native.delivery.epochs.close": handleNativeRpc,
  "native.delivery.epochs.gap.resolve": handleNativeRpc,
  "native.services.delivery.apply": handleNativeRpc,
  "native.services.delivery.status": handleNativeRpc,
  "native.services.delivery.ack": handleNativeRpc,
  "native.services.delivery.result.read": handleNativeRpc,
  "native.services.upload.begin": handleNativeRpc,
  "native.services.upload.append": handleNativeRpc,
  "native.services.upload.commit": handleNativeRpc,
  "native.services.upload.status": handleNativeRpc,
  "native.services.upload.cancel": handleNativeRpc,
  "native.services.desktop.stop": handleNativeRpc,
  "native.services.assistant.delegation.publicKey": handleNativeRpc,
  "native.services.assistant.observations.ingest": handleNativeRpc,
  "native.services.assistant.delegation.origin": handleNativeRpc,
  "native.services.assistant.delegation.nativeChallenge": handleNativeRpc,
  "native.services.assistant.delegation.attest": handleNativeRpc,
  "native.services.assistant.delegation.issue": handleNativeRpc,
  "native.services.assistant.delegation.issue.status": handleNativeRpc,
  "native.services.assistant.delegation.challenge": handleNativeRpc,
  "native.services.assistant.delegation.call": handleNativeRpc,
  "native.services.assistant.delegation.revoke": handleNativeRpc,
  "native.services.assistant.presence.get": handleNativeRpc,
  "native.services.assistant.visibility.epoch": handleNativeRpc,
  "native.services.assistant.notification.authorize": handleNativeRpc,
  "native.services.assistant.workspace.authorize": handleNativeRpc,
  "native.services.assistant.background.execute": handleNativeRpc,
  "native.services.assistant.browser.panel": handleNativeRpc,
  "native.services.assistant.visibility.revoke": handleNativeRpc,
  "native.services.assistant.visibility.reopen": handleNativeRpc,
  "native.services.assistant.presence.set": handleNativeRpc,
  "native.services.desktop.status": handleNativeRpc,
  "native.services.desktop.status.wait": handleNativeRpc,
  "native.services.runtimeLogs.bridge.describe": handleNativeRpc,
  "native.services.runtimeLogs.access.issue": handleNativeRpc,
  "native.services.runtimeLogs.terminals.append": handleNativeRpc,
  "native.services.runtimeLogs.terminals.demand": handleNativeRpc,
  "native.services.conversation.bridge.describe": handleNativeRpc,
  "native.services.conversation.access.issue": handleNativeRpc,
  "native.services.conversation.desktop.take": handleNativeRpc,
  "native.services.conversation.desktop.finish": handleNativeRpc,
  "native.services.conversation.desktop.authorize": handleNativeRpc,
  "native.services.social.bridge.describe": handleNativeRpc,
  "native.services.social.access.issue": handleNativeRpc,
  "native.services.social.native.status": handleNativeRpc,
  "native.services.social.native.enroll": handleNativeRpc,
  "native.services.social.native.register": handleNativeRpc,
  "native.services.social.native.authority": handleNativeRpc,
  "native.services.social.native.reset": handleNativeRpc,
  "native.services.workspace.format": handleNativeRpc,
  "sessions.managedTurn.begin": handleSessionsRpc,
  "sessions.managedTurn.end": handleSessionsRpc,
  "sessions.managedTurn.status": handleSessionsRpc,
  "sessions.files.revertPlan": handleSessionsRpc,
  "sessions.files.revert": handleSessionsRpc,
  "sessions.rewind.status": handleSessionsRpc,
  "sessions.rewind.plan": handleSessionsRpc,
  "sessions.rewind.apply": handleSessionsRpc,
  "sessions.rewind.undo": handleSessionsRpc,
  "sessions.list": handleSessionsRpc,
  "sessions.pin.state": handleSessionsRpc,
  "sessions.pin.apply": handleSessionsRpc,
  "sessions.pin.receipt": handleSessionsRpc,
  "sessions.update": handleSessionsRpc,
  "sessions.delete": handleSessionsRpc,
  "sessions.page": handleSessionsRpc,
  "sessions.sideQuestion": handleSessionsRpc,
  "sessions.messageSuggestion": handleSessionsRpc,
  "sessions.sideThreads.read": handleSessionsRpc,
  "sessions.sideThreads.change": handleSessionsRpc,
  "sessions.subagentMessage": handleSessionsRpc,
  "sessions.sync": handleSessionsRpc,
  "commands.status": handleSessionsRpc,
  "sessions.desktopLive": handleSessionsRpc,
  "sessions.queue.get": handleSessionsRpc,
  "sessions.queue.change": handleSessionsRpc,
  "sessions.queue.claim": handleSessionsRpc,
  "sessions.queue.finish": handleSessionsRpc,
  "sessions.queue.release": handleSessionsRpc,
  "sessions.queue.lease": handleSessionsRpc,
  "sessions.syncChunk": handleSessionsRpc,
  "sessions.block": handleSessionsRpc,
  "sessions.inlineVisual": handleSessionsRpc,
  "sessions.mcpApp.callTool": handleSessionsRpc,
  "sessions.mcpApp.readResource": handleSessionsRpc,
  "sessions.mcpApp.modelContext": handleSessionsRpc,
  "sessions.workedTime": handleSessionsRpc,
  "sessions.get": handleSessionsRpc,
  "sessions.approvalGrants.list": handleSessionsRpc,
  "sessions.approvalGrants.revoke": handleSessionsRpc,
  "sessions.operator.get": handleSessionsRpc,
  "sessions.operator.end": handleSessionsRpc,
  "sessions.operator.prepare": handleSessionsRpc,
  "sessions.contextual.preview": handleSessionsRpc,
  "commands.dispatch": handleSessionsRpc,
  "sync.pull": handleSessionsRpc,
  "sync.push": handleSessionsRpc,
  "usage.sessions.read": handleSessionsRpc,
  "usage.limits.read": handleUsageRpc,
  "usage.quota.read": handleUsageRpc,
  "usage.cost.read": handleUsageRpc,
  "usage.planShare.read": handleUsageRpc,
  "usage.quotaHistory.read": handleUsageRpc,
  "usage.quotaHistory.import": handleUsageRpc,
  "usage.rows.read": handleUsageRpc,
  [HOST_USAGE_LEDGER_QUERY_METHOD]: handleUsageRpc,
  ...Object.fromEntries(
    PULL_REQUESTS_OWNER_METHODS.map((method) => [method, handlePullRequestsRpc]),
  ),
  "attachments.claim": handleSessionsRpc,
  "attachments.release": handleSessionsRpc,
  "attachments.claims": handleSessionsRpc,
  "attachments.status": handleSessionsRpc,
  "attachments.upload": handleSessionsRpc,
  "attachments.uploadGrant": handleSessionsRpc,
  "attachments.read": handleSessionsRpc,
  "attachments.readGrant": handleSessionsRpc,
  "projects.workspacePolicy.get": handleProjectsRpc,
  "projects.workspacePolicy.update": handleProjectsRpc,
  "projects.list": handleProjectsRpc,
  "workItems.search": handleGithubWorkItemsRpc,
  "workItems.get": handleGithubWorkItemsRpc,
  "projects.directory": handleProjectsRpc,
  "projects.sessionLayout.read": handleProjectsRpc,
  "projects.sessionLayout.apply": handleProjectsRpc,
  "projects.icons": handleProjectsRpc,
  "projects.browse": handleProjectsRpc,
  "projects.createDirectory": handleProjectsRpc,
  "projects.open": handleProjectsRpc,
  "projects.clone": handleProjectsRpc,
  "projects.clone.progress": handleProjectsRpc,
  "projects.clone.start": handleProjectsRpc,
  "projects.clone.status": handleProjectsRpc,
  "projects.clone.cancel": handleProjectsRpc,
  "projects.organization.read": handleProjectsRpc,
  "projects.organization.patch": handleProjectsRpc,
  "projects.organization.status": handleProjectsRpc,
  "terminals.list": handleTerminalsRpc,
  "terminals.create": handleTerminalsRpc,
  "terminals.read": handleTerminalsRpc,
  "terminals.write": handleTerminalsRpc,
  "terminals.resize": handleTerminalsRpc,
  "terminals.interrupt": handleTerminalsRpc,
  "terminals.close": handleTerminalsRpc,
  "terminals.pty.desktop.list": handleTerminalsRpc,
  "terminals.pty.desktop.create": handleTerminalsRpc,
  "terminals.pty.desktop.attach": handleTerminalsRpc,
  "terminals.pty.desktop.read": handleTerminalsRpc,
  "terminals.pty.desktop.write": handleTerminalsRpc,
  "terminals.pty.desktop.status": handleTerminalsRpc,
  "terminals.pty.desktop.resize": handleTerminalsRpc,
  "terminals.pty.desktop.detach": handleTerminalsRpc,
  "terminals.pty.desktop.close": handleTerminalsRpc,
  "desktop.status": handleDesktopRpc,
  "desktop.stop": handleDesktopRpc,
  "desktop.request": handleDesktopRpc,
  "desktop.helper.request": handleDesktopRpc,
  "assistant.request": handleAssistantRpc,
  "assistant.ownerActive": handleAssistantRpc,
  "conversation.desktop.take": handleConversationRpc,
  "conversation.desktop.finish": handleConversationRpc,
  "conversation.desktop.authorize": handleConversationRpc,
  "conversation.bridge.describe": handleConversationRpc,
  "conversation.access.issue": handleConversationRpc,
  "runtimeLogs.terminals.append": handleConversationRpc,
  "runtimeLogs.terminals.demand": handleConversationRpc,
  "runtimeLogs.bridge.describe": handleConversationRpc,
  "runtimeLogs.access.issue": handleConversationRpc,
  "runtimeLogs.monitors.list": handleRuntimeLogsRpc,
  "runtimeLogs.monitors.start": handleRuntimeLogsRpc,
  "runtimeLogs.monitors.stop": handleRuntimeLogsRpc,
  "runtimeLogs.read": handleRuntimeLogsRpc,
  "runtimeLogs.sources": handleRuntimeLogsRpc,
  "devServers.linkTarget": handleDevelopmentRpc,
  "devServers.tunnelAccess": handleDevelopmentRpc,
  "devServers.setTunnelAccess": handleDevelopmentRpc,
  "devServers.list": handleDevelopmentRpc,
  "devServers.details": handleDevelopmentRpc,
  "devServers.start": handleDevelopmentRpc,
  "devServers.stop": handleDevelopmentRpc,
  "devServers.kill": handleDevelopmentRpc,
  "devServers.restart": handleDevelopmentRpc,
  "devServers.logs": handleDevelopmentRpc,
  "devServers.openExternal": handleDevelopmentRpc,
  "resources.read": handleResourcesRpc,
  "diagnostics.logs.read": handleDiagnosticsLogsRpc,
  "browser.profiles.list": handleBrowserRpc,
  "browser.profiles.sources": handleBrowserRpc,
  "browser.profiles.update": handleBrowserRpc,
  "browser.setup": handleBrowserRpc,
  "browser.status": handleBrowserRpc,
  "browser.claim": handleBrowserRpc,
  "browser.release": handleBrowserRpc,
  "browser.open": handleBrowserRpc,
  "browser.resize": handleBrowserRpc,
  "browser.frame": handleBrowserRpc,
  "browser.input": handleBrowserRpc,
  "browser.dialog": handleBrowserRpc,
  "browser.appearance": handleBrowserRpc,
  "browser.close": handleBrowserRpc,
  "browser.annotation.start": handleBrowserRpc,
  "browser.annotation.hover": handleBrowserRpc,
  "browser.annotation.select": handleBrowserRpc,
  "browser.annotation.parent": handleBrowserRpc,
  "browser.annotation.traverse": handleBrowserRpc,
  "browser.annotation.clear": handleBrowserRpc,
  "browser.annotation.read": handleBrowserRpc,
  "browser.annotation.cancel": handleBrowserRpc,
  "environment.describe": handleEnvironmentRpc,
  "environment.persistence.status": handleEnvironmentRpc,
  "environment.persistence.recover": handleEnvironmentRpc,
  "personal.accounts": handleConnectionsRpc,
  "webResearch.status": handleConnectionsRpc,
  "smartHome.status": handleConnectionsRpc,
  "smartHome.everyday": handleConnectionsRpc,
  "smartHome.save": handleConnectionsRpc,
  "smartHome.test": handleConnectionsRpc,
  "smartHome.remove": handleConnectionsRpc,
  "voice.clientSecret": handleVoiceRpc,
  "push.register": handlePushRpc,
  "push.unregister": handlePushRpc,
  "push.test": handlePushRpc,
  "approvals.mirror": handleApprovalsRpc,
  "approvals.list": handleApprovalsRpc,
  "approvals.decide": handleApprovalsRpc,
  "approvals.decisions": handleApprovalsRpc,
  "voice.local.inspect": handleVoiceRpc,
  "voice.realtime.secret": handleVoiceRpc,
  "voice.call.desktopDefault": handleVoiceRpc,
  "voice.call.preferences.get": handleVoiceRpc,
  "voice.call.preferences.set": handleVoiceRpc,
  "voice.cloud.status": handleVoiceRpc,
  "voice.cloud.setKey": handleVoiceRpc,
  "voice.cloud.transcribe": handleVoiceRpc,
  "voice.dictation.process": handleVoiceRpc,
  "voice.dictation.cancel": handleVoiceRpc,
  "voice.cloud.models": handleVoiceRpc,
  "voice.local.setup": handleVoiceRpc,
  "voice.local.setupStatus": handleVoiceRpc,
  "voice.local.models": handleVoiceRpc,
  "voice.local.modelAction": handleVoiceRpc,
  "voice.local.modelStatus": handleVoiceRpc,
  "voice.local.modelCancel": handleVoiceRpc,
  "voice.local.speak": handleVoiceRpc,
  "voice.local.speechNext": handleVoiceRpc,
  "voice.local.speechCancel": handleVoiceRpc,
  "voice.local.start": handleVoiceRpc,
  "voice.local.transcribe": handleVoiceRpc,
  "voice.realtime.start": handleVoiceRpc,
  "voice.realtime.audio": handleVoiceRpc,
  "voice.realtime.next": handleVoiceRpc,
  "voice.realtime.interrupt": handleVoiceRpc,
  "voice.realtime.text": handleVoiceRpc,
  "voice.realtime.end": handleVoiceRpc,
  "voice.call.settings.get": handleVoiceRpc,
  "voice.call.settings.set": handleVoiceRpc,
  "secrets.owner.list": handleSecretsOwnerRpc,
  "secrets.input.list": handleSecretInputRpc,
  "secrets.input.answer": handleSecretInputRpc,
  "drafts.presence.report": handleDraftPresenceRpc,
  ...Object.fromEntries(DESKTOP_RECORD_METHODS.map((method) => [method, handleDesktopRecordsRpc])),
  ...Object.fromEntries(HARNESS_COMMAND_METHODS.map((method) => [method, handleHarnessCommandRpc])),
  ...Object.fromEntries(SINGLE_OWNER_METHODS.map((method) => [method, handleSingleOwnerRpc])),
  "projects.groups.unlock": handleGroupLockRpc,
  "projects.groups.authorizeHidden": handleGroupLockRpc,
  "projects.groups.lock": handleGroupLockRpc,
  "projects.groups.setHidden": handleGroupLockRpc,
  "secrets.owner.revoke": handleSecretsOwnerRpc,
  "activity.record": handleActivityOwnerRpc,
  "activity.days": handleActivityOwnerRpc,
  "activity.summary": handleActivityOwnerRpc,
  "sessions.lifecycle.get": handleSessionLifecycleRpc,
  "sessions.lifecycle.list": handleSessionLifecycleRpc,
  "sessions.lifecycle.states": handleSessionLifecycleRpc,
  [SESSION_ROW_EXTRAS_METHOD]: handleSessionLifecycleRpc,
  "sessions.lifecycle.settle": handleSessionLifecycleRpc,
  "sessions.lifecycle.unsettle": handleSessionLifecycleRpc,
  "sessions.lifecycle.configure": handleSessionLifecycleRpc,
  "sessions.taskLink.get": handleSessionLifecycleRpc,
  "sessions.taskLink.link": handleSessionLifecycleRpc,
  "sessions.taskLink.unlink": handleSessionLifecycleRpc,
  "sessions.taskLink.listForTask": handleSessionLifecycleRpc,
  "decisionModels.sources.list": handleDecisionModelsRpc,
  "liveStream.status": handleLiveStreamRpc,
  "liveStream.start": handleLiveStreamRpc,
  "liveStream.stop": handleLiveStreamRpc,
  "liveStream.demo": handleLiveStreamRpc,
  "liveStream.report": handleLiveStreamRpc,
  "liveStream.obsSetup": handleLiveStreamRpc,
  "liveStream.obsStream": handleLiveStreamRpc,
  "liveStream.obsCredentials": handleLiveStreamRpc,
  "liveStream.eulerKey": handleLiveStreamRpc,
  "liveStream.live.accounts": handleLiveStreamRpc,
  "liveStream.live.status": handleLiveStreamRpc,
  "liveStream.live.start": handleLiveStreamRpc,
  "liveStream.live.stop": handleLiveStreamRpc,
  ...Object.fromEntries(STUDIO_OWNER_RPC_METHODS.map((method) => [method, handleStudioRpc])),
  "decisionModels.sources.add": handleDecisionModelsRpc,
  "decisionModels.sources.update": handleDecisionModelsRpc,
  "decisionModels.sources.remove": handleDecisionModelsRpc,
  "decisionModels.sources.test": handleDecisionModelsRpc,
  "decisionModels.sources.evaluate": handleDecisionModelsRpc,
  "decisionModels.discovery.scan": handleDecisionModelsRpc,
  "decisionModels.discovery.cancel": handleDecisionModelsRpc,
  "decisionModels.discovery.results": handleDecisionModelsRpc,
  "decisionModels.discovery.settings.get": handleDecisionModelsRpc,
  "decisionModels.discovery.settings.set": handleDecisionModelsRpc,
  "decisionModels.manual.verify": handleDecisionModelsRpc,
  "decisionModels.firstRun.get": handleDecisionModelsRpc,
  "decisionModels.firstRun.set": handleDecisionModelsRpc,
  "decisionModels.local.hardware": handleDecisionModelsRpc,
  "decisionModels.local.recommend": handleDecisionModelsRpc,
  "decisionModels.local.plan": handleDecisionModelsRpc,
  "decisionModels.local.install": handleDecisionModelsRpc,
  "decisionModels.local.installStart": handleDecisionModelsRpc,
  "decisionModels.local.installProgress": handleDecisionModelsRpc,
  "decisionModels.local.cancelInstall": handleDecisionModelsRpc,
  "decisionModels.local.start": handleDecisionModelsRpc,
  "decisionModels.local.stop": handleDecisionModelsRpc,
  "decisionModels.local.uninstall": handleDecisionModelsRpc,
  "decisionModels.local.status": handleDecisionModelsRpc,
  "decisionModels.routing.get": handleDecisionModelsRpc,
  "decisionModels.routing.set": handleDecisionModelsRpc,
  "decisionModels.catalog.get": handleDecisionModelsRpc,
  "decisionModels.decide": handleDecisionModelsRpc,
  "decision.assist": handleDecisionModelsRpc,
  "voice.local.keepAlive": handleVoiceRpc,
  "voice.local.release": handleVoiceRpc,
  "providers.center.read": handleProvidersRpc,
  "providers.acp.patchMetadata": handleProvidersRpc,
  "ollama.status": handleOllamaRpc,
  "ollama.start": handleOllamaRpc,
  "ollama.pull.start": handleOllamaRpc,
  "ollama.pull.cancel": handleOllamaRpc,
  "ollama.port.set": handleOllamaRpc,
  "ollama.opencode.save": handleOllamaRpc,
  "models.list": handleProvidersRpc,
  "modelRouting.get": handleModelRoutingRpc,
  "modelRouting.save": handleModelRoutingRpc,
  "providerDefaults.get": handleProviderDefaultsRpc,
  "providerDefaults.save": handleProviderDefaultsRpc,
  "modelRouting.status": handleModelRoutingRpc,
  "modelRouting.resolve": handleModelRoutingRpc,
  "modelRouting.catalogFacts": handleModelRoutingRpc,
  "appearance.backgroundSuggestions": handleAppearanceRpc,
  "appearance.jobs.start": handleAppearanceRpc,
  "appearance.jobs.list": handleAppearanceRpc,
  "appearance.jobs.result": handleAppearanceRpc,
  "appearance.jobs.cancel": handleAppearanceRpc,
  "appearance.jobs.dismiss": handleAppearanceRpc,
  "assistant.builder.interview": handleAssistantBuilderRpc,
  "assistant.builder.avatarGenerate": handleAssistantBuilderRpc,
  "assistant.builder.avatarRead": handleAssistantBuilderRpc,
  "providers.desktop.read": handleProvidersRpc,
  "providers.desktop.patch": handleProvidersRpc,
  "providers.desktop.status": handleProvidersRpc,
  "providers.desktop.quota.refresh": handleProvidersRpc,
  generic_acp_list: handleProvidersRpc,
  generic_acp_save: handleProvidersRpc,
  generic_acp_remove: handleProvidersRpc,
  generic_acp_registry: handleProvidersRpc,
  generic_acp_install: handleProvidersRpc,
  generic_acp_cancel_install: handleProvidersRpc,
  handoff_history_save: handleProvidersRpc,
  handoff_history_read: handleProvidersRpc,
  "devices.preview.mobile.start": handleDevicesRpc,
  "devices.preview.mobile.status": handleDevicesRpc,
  "devices.preview.impact": handleDevicesRpc,
  "devices.setup": handleDevicesRpc,
  "devices.stop": handleDevicesRpc,
  "devices.status": handleDevicesRpc,
  "devices.preflight": handleDevicesRpc,
  "devices.preview": handleDevicesRpc,
  "devices.preview.status": handleDevicesRpc,
  "devices.start": handleDevicesRpc,
  "devices.list": handleDevicesRpc,
  "devices.boot": handleDevicesRpc,
  "devices.capture": handleDevicesRpc,
  "devices.sources.list": handleDevicesRpc,
  "devices.sources.save": handleDevicesRpc,
  "devices.sources.remove": handleDevicesRpc,
  "devices.sources.connect": handleDevicesRpc,
  "devices.recording.start": handleDevicesRpc,
  "devices.recording.stop": handleDevicesRpc,
  "devices.recording.status": handleDevicesRpc,
  "devices.stream": handleDevicesRpc,
  "devices.touch": handleDevicesRpc,
  "devices.control.status": handleDevicesRpc,
  "devices.control.claim": handleDevicesRpc,
  "devices.control.release": handleDevicesRpc,
  "devices.control.renew": handleDevicesRpc,
  "devices.inspect": handleDevicesRpc,
  "devices.action": handleDevicesRpc,
  "host.settings.get": handleDevicesRpc,
  "host.settings.save": handleDevicesRpc,
  "bykit.update.check": handleDevicesRpc,
  "bykit.update.install": handleDevicesRpc,
  "mobile.pairing.create": handleDevicesRpc,
  "mobile.pairing.status": handleDevicesRpc,
  "mobile.pairing.cancel": handleDevicesRpc,
  "host.access.read": handleDevicesRpc,
  "devices.revokeOther": handleDevicesRpc,
  "devices.setManagement": handleDevicesRpc,
  "devices.setFileAccess": handleDevicesRpc,
  "devices.applyRecovery": handleDevicesRpc,
  "devices.paired": handleDevicesRpc,
  "mobile.access.status": handleDevicesRpc,
  "mobile.access.enable": handleDevicesRpc,
  "mobile.access.disable": handleDevicesRpc,
  "desktop.access.status": handleDevicesRpc,
  "desktop.access.setEnabled": handleDevicesRpc,
  "desktop.nearby.list": handleDevicesRpc,
  "desktop.nearby.answer": handleDevicesRpc,
  "tunnels.status": handleDevicesRpc,
  "tunnels.start": handleDevicesRpc,
  "tunnels.stop": handleDevicesRpc,
  "tunnels.credential": handleDevicesRpc,
  "tunnels.phones": handleDevicesRpc,
  "devices.bindProofKey": handleDevicesRpc,
  "devices.revokeSelf": handleDevicesRpc,
  "shell.profiles": handleProvidersRpc,
  "shell.setProfile": handleProvidersRpc,
  "shell.setProfileReviewed": handleProvidersRpc,
  "machine.changes": handleDevicesRpc,
  "events.read": handleSessionsRpc,
  "history.import.preview": handleSessionsRpc,
  "history.import.commit": handleSessionsRpc,
  "history.import.status": handleSessionsRpc,
  "history.import.cancel": handleSessionsRpc,
  "worktrees.removal.review": handleWorktreesRpc,
  "worktrees.removal.approve": handleWorktreesRpc,
  "worktrees.removal.status": handleWorktreesRpc,
  "ssh.workspace.catalog.read": handleDevicesRpc,
  "ssh.workspace.review": handleDevicesRpc,
  "ssh.workspace.approve": handleDevicesRpc,
  "ssh.workspace.status": handleDevicesRpc,
  "ssh.workspace.close.review": handleDevicesRpc,
  "ssh.workspace.close.approve": handleDevicesRpc,
  "preferences.desktop.read": handleProjectsRpc,
  "preferences.desktop.template.read": handleProjectsRpc,
  "preferences.desktop.patch": handleProjectsRpc,
  "preferences.desktop.status": handleProjectsRpc,
  "notes.list": handleNotesRpc,
  "notes.get": handleNotesRpc,
  "notes.upsert": handleNotesRpc,
  "notes.delete": handleNotesRpc,
  "inbox.provider.status": handleInboxRpc,
  "inbox.provider.request": handleInboxRpc,
  "inbox.provider.result": handleInboxRpc,
  "inbox.list": handleInboxRpc,
  "automations.list": handleTasksRpc,
  "automations.preview": handleTasksRpc,
  "automations.propose": handleTasksRpc,
  "automations.save": handleTasksRpc,
  "automations.delete": handleTasksRpc,
  "automations.runs": handleTasksRpc,
  "automations.runNow": handleTasksRpc,
  "automations.decide": handleTasksRpc,
  "sprints.list": handleTasksRpc,
  "sprints.get": handleTasksRpc,
  "sprints.create": handleTasksRpc,
  "sprints.update": handleTasksRpc,
  "sprints.start": handleTasksRpc,
  "sprints.complete": handleTasksRpc,
  "sprints.archive": handleTasksRpc,
  "sprints.plan": handleTasksRpc,
  "sprints.report": handleTasksRpc,
  "sprints.ingest": handleTasksRpc,
  "sprints.epicContext": handleTasksRpc,
  "tasks.snapshotWithCursor": handleTasksRpc,
  "tasks.events": handleTasksRpc,
  "tasks.list": handleTasksRpc,
  "tasks.save": handleTasksRpc,
  "tasks.move": handleTasksRpc,
  "tasks.start": handleTasksRpc,
  "tasks.reorder": handleTasksRpc,
  "tasks.retarget": handleTasksRpc,
  "tasks.review.recheck": handleTasksRpc,
  "tasks.finishWithFindings": handleTasksRpc,
  "tasks.notes.read": handleTasksRpc,
  "tasks.notes.resolve": handleTasksRpc,
  "tasks.delete": handleTasksRpc,
  "epics.list": handleTasksRpc,
  "epics.create": handleTasksRpc,
  "epics.finalReview.recheck": handleTasksRpc,
  "epics.final-review.recheck": handleTasksRpc,
  "work.compose": handleTasksRpc,
  "work.forSession": handleTasksRpc,
  "automations.stopRun": handleTasksRpc,
  "tasks.preflight": handleTasksRpc,
  "tasks.helpers": handleTasksRpc,
  "tasks.evaluation.save": handleTasksRpc,
  "epics.approve": handleTasksRpc,
  "epics.update": handleTasksRpc,
  "epics.replan": handleTasksRpc,
  "epics.cancel": handleTasksRpc,
  "epics.delete": handleTasksRpc,
  "stewards.list": handleTasksRpc,
  "stewards.save": handleTasksRpc,
  "stewards.delete": handleTasksRpc,
  "stewards.runNow": handleTasksRpc,
  "stewards.decline": handleTasksRpc,
  "crews.active.list": handleCrewsRpc,
  "crews.member.ask": handleCrewsRpc,
  "crews.list": handleCrewsRpc,
  "crews.schema": handleCrewsRpc,
  "crews.inspect": handleCrewsRpc,
  "crews.save": handleCrewsRpc,
  "crews.delete": handleCrewsRpc,
  "crews.deleteRun": handleCrewsRpc,
  "crews.agent.save": handleCrewsRpc,
  "crews.agent.delete": handleCrewsRpc,
  "crews.agent.group.update": handleCrewsRpc,
  "crews.start": handleCrewsRpc,
  "crews.get": handleCrewsRpc,
  "crews.assign": handleCrewsRpc,
  "crews.request": handleCrewsRpc,
  "crews.resolve": handleCrewsRpc,
  "crews.respond": handleCrewsRpc,
  "crews.answer": handleCrewsRpc,
  "crews.pause": handleCrewsRpc,
  "crews.stop": handleCrewsRpc,
  "crews.resume": handleCrewsRpc,
  "crews.accept": handleCrewsRpc,
  "crews.finish": handleCrewsRpc,
  "git.diff": handleGitRpc,
  "git.branches": handleGitRpc,
  "git.switch": handleGitRpc,
  "git.createBranch": handleGitRpc,
  "git.worktrees": handleGitRpc,
  "git.worktreeCreate": handleGitRpc,
  "git.worktreeRemovalReview": handleGitRpc,
  "git.worktreeRemove": handleGitRpc,
  "git.index": handleGitRpc,
  "git.generateText": handleGitRpc,
  "git.fileDiff": handleGitRpc,
  "git.action": handleGitRpc,
  "files.read": handleFilesRpc,
  "files.readGrant": handleFilesRpc,
  "files.list": handleFilesRpc,
  "files.index": handleFilesRpc,
  "workspace.run": handleFilesRpc,
  "files.search": handleFilesRpc,
  "files.searchContent": handleFilesRpc,
  "files.create": handleFilesRpc,
  "files.write": handleFilesRpc,
};
export function hasOwnerRpcMethod(method: string): boolean {
  return Object.hasOwn(handlers, method);
}

export async function dispatchOwnerRpc(
  dependencies: Dependencies,
  request: OwnerRpcRequest,
): Promise<void> {
  const method = request.input.method;
  const handler =
    typeof method === "string" && hasOwnerRpcMethod(method) ? handlers[method] : undefined;
  if (!handler) throw new Error("Unsupported host method");
  if (method === "sessions.desktopLive") {
    // A phone consumes the directory projection. Only desktop credentials can publish it.
    if (request.deviceKind === "phone")
      throw new Error("Desktop heartbeat requires a desktop credential.");
    dependencies.approvals.noteDesktop(request.tokenHash);
  }
  const diagnosticParams = handler === handleConnectionsRpc ? {} : request.params;
  const startedAt = performance.now();
  const trace = currentRequestTrace();
  if (trace) trace.handlerStartedAt = startedAt;
  const signal = request.domainContext?.signal;
  try {
    const work = handler(dependencies, request);
    await (signal
      ? untilAborted(
          work,
          signal,
          String(method),
          ownerRpcDeadlineMs(String(method), request.params),
        )
      : work);
  } catch (error) {
    const failedAt = performance.now();
    if (trace) trace.handlerEndedAt = failedAt;
    const fields = {
      ...rpcFailureFields(error, request),
      ms: Math.round(failedAt - startedAt),
      ...tracedSlowFields(trace, String(method), diagnosticParams, failedAt),
    };
    // A refusal made before execution is a normal answer to the caller, not a Host failure.
    if (error instanceof ProviderBinaryUnavailableError && method === HARNESS_COMMAND_METHOD)
      rpcLog.debug("provider unavailable", { ...fields, provider: error.provider });
    else if (error instanceof HostDomainRefusalError) rpcLog.debug("refused", fields);
    else rpcLog.warn("handler failed", fields);
    throw error;
  }
  const finishedAt = performance.now();
  if (trace) trace.handlerEndedAt = finishedAt;
  const ms = Math.round(finishedAt - startedAt);
  const traced = tracedSlowFields(trace, String(method), diagnosticParams, finishedAt);
  if (traced || ms >= slowRpcThresholdMs(String(method), request.params))
    rpcLog.warn("slow call", { method: String(method), ms, ...traced });
}
