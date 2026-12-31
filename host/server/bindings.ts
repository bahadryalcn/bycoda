import { AsyncLocalStorage } from "node:async_hooks";
import { type RemoteProvider } from "../../src/features/connections/model/protocol";
import { HostAssistantKeepAwake } from "../assistant/core/assistant-keep-awake";
import { NativeAdmissionOwner } from "../assistant/native/assistant-native-admission";
import { AssistantNativeVoiceLeases } from "../assistant/native/assistant-native-voice-leases";
import { AssistantVisibilityAdmission } from "../assistant/native/assistant-visibility-admission";
import { AssistantVisibilityFence } from "../assistant/native/assistant-visibility-fence";
import { AssistantWorkspaceOwner } from "../assistant/native/assistant-workspace-owner";
import { AssistantObservationHostPages } from "../assistant/observations/assistant-observation-host-pages";
import { AssistantObservationJournal } from "../assistant/observations/assistant-observation-journal";
import { AssistantObservationNativePages } from "../assistant/observations/assistant-observation-native-pages";
import { AssistantObservationPages } from "../assistant/observations/assistant-observation-pages";
import { AssistantObservationProjectPages } from "../assistant/observations/assistant-observation-project-pages";
import { RoomAttestationSigner } from "../assistant/room/assistant-room-attestation";
import { AssistantRoomNotebook } from "../assistant/room/assistant-room-notebook";
import { HostAssistant } from "../assistant/service";
import { AttachmentOwnership } from "../attachments/attachment-ownership";
import type { ImagePreviews } from "../attachments/image-preview";
import { TranscriptImageGrants } from "../attachments/transcript-image-http";
import { AttachmentUploadGrants } from "../attachments/attachment-upload-http";
import { HostAutomations } from "../automations/automations";
import { BrowserRuntime } from "../browser/browser-runtime";
import { SessionBrowserRegistry } from "../browser/shared-browser";
import type { BrowserRecordingService } from "../browser/browser-recording";
import { ConversationDesktopControlTools } from "../conversation/conversation-desktop-control-tools";
import type { AccountPlatformRuntime } from "./account-platform";
import type { DecisionModelsService } from "../decision-models/decision-service";
import type { OpenRequests } from "./open-requests";
import { ConversationEpicTools } from "../conversation/conversation-epic-tools";
import { ConversationSecretTools } from "../secrets/conversation-secret-tools";
import type { PullRequestWatchEngine } from "../pull-requests/watch-engine";
import type { PullRequestTools } from "../pull-requests/pull-request-tools";
import type { PullRequestService } from "../pull-requests/pull-request-service";
import { ConversationManagementRuntime } from "../conversation/conversation-management-runtime";
import {
  ConversationManagementTools,
  type GlobalManagementPrincipal,
  type ManagementAction,
} from "../conversation/conversation-management-tools";
import { ConversationPreviewWorkflow } from "../conversation/conversation-preview";
import type { BykitUpdater } from "../bykit/bykit-updater";
import type { HeadlessPages } from "../headless/headless-pages";
import { ConversationProjectTools } from "../conversation/conversation-project-tools";
import { ConversationRuntimeReadTools } from "../conversation/conversation-runtime-read-tools";
import { ConversationStewardTools } from "../conversation/conversation-steward-tools";
import { ConversationTaskQueueTools } from "../conversation/conversation-task-queue-tools";
import { ConversationThreadCrewTools } from "../conversation/conversation-thread-crew-tools";
import { ConversationThreadWorkTools } from "../conversation/conversation-thread-work-tools";
import { ConversationDesktopRelay } from "../conversation/conversation-tools";
import { ConversationWorkspaceTools } from "../conversation/conversation-workspace-tools";
import { HostCrews } from "../crews/crews";
import { HostDesktopHelper } from "../desktop-helper";
import { HostDesktopControl } from "../desktop/desktop-control-host";
import type { RemoteActivityFeed } from "../desktop/remoteActivity";
import { DesktopSessions } from "../desktop/desktopSessions";
import { DevServerAccess } from "../dev-servers/dev-server-access";
import { DevServersService } from "../dev-servers/dev-servers";
import type { DeviceHostBinding } from "../devices/ssh/device-source-router";
import { DevicePreviews } from "../devices/device-preview";
import { ResourceDiagnostics } from "../diagnostics/resource-diagnostics";
import { HostEngine } from "../engine";
import { RuntimeLogMonitors } from "../execution/runtime-log-monitors";
import { RuntimeLogAccess } from "../execution/runtime-log-tools";
import { RuntimeLogsService } from "../execution/runtime-logs";
import type { RuntimeLogWaiter } from "../execution/runtime-log-wait";
import { RuntimeTerminalLogs } from "../execution/runtime-terminal-logs";
import { GitWatches } from "../git/git-watch";
import { HostEpics } from "../epics/epics";
import type { HostNotes } from "../notes/host-notes";
import { McpHttp } from "../mcp/mcp-http";
import type { McpHub } from "../mcp/hub/hub";
import { MobileLanAccess } from "../mobile/mobile-lan";
import { MobilePairing } from "../mobile/mobile-pairing";
import { GenericAcpService } from "../providers/generic-acp";
import { ModelCatalogCache } from "../providers/model-catalog-cache";
import { ProviderInboxBridge } from "../providers/provider-inbox";
import { QueueDrainer } from "../sessions/queue-drainer";
import { SessionQueues } from "../sessions/session-queue";
import { TranscriptPages } from "../sessions/transcriptPage";
import { SocialService } from "../social/social";
import { XBrowserSessions } from "../social/social-browser";
import { SocialPeers } from "../social/social-peers";
import { SocialTransport } from "../social/social-transport";
import { HostSprints } from "../sprints/sprints";
import { HostStewards } from "../stewards/stewards";
import { RevisionWaits } from "../storage/revisionWait";
import { SyncTransfers } from "../sync/sync-transfer";
import { HandoffHistoryStore } from "../tasks/handoff-history";
import { HostTasks } from "../tasks/tasks";
import { HostTerminals } from "../terminals/terminals";
import { HostBulkTransfers } from "../transport/http/bulk";
import { HostSubscriptionHub } from "../transport/ws/subscriptions";
import { ExternalTunnels } from "../tunnels/tunnels";
import { VoiceCloudCredentials } from "../voice/voice-cloud-credentials";
import type { LiveStreamService } from "../live-stream/service";
import type { StudioService } from "../studio/service";
import { LocalVoiceService } from "../voice/voice-local";
import { VoiceSetupService } from "../voice/voice-setup";
import type { VoiceCallSettingsStore } from "../voice/voice-call-settings";
import type { VoiceRealtimeRelays } from "../voice/voice-realtime-relay";
import type { ApprovalRegistry } from "../approvals/approval-registry";
import type { PushNotifications } from "../push/push-service";
import type { PushDeviceStore } from "../push/push-store";
import { RemoteChanges } from "../workspaces/remoteChanges";
import { WorkspaceCommands } from "../workspaces/workspace-commands";
import type { createAssistantRuntime } from "./assistant";
import type { createAssistantDisclosureRuntime } from "./assistant-disclosure";
import type { createAssistantNativeRuntime } from "./assistant-native";
import type { createCommandsRuntime } from "./commands";
import type { createDevelopmentRuntime } from "./development";
import type { createDevicesRuntime } from "./devices";
import type { createEnvironmentRuntime } from "./environment";
import type { createGitRuntime } from "./git";
import type { createHttpRuntime } from "./http";
import type { createManagementRuntime } from "./management";
import type { createMobileRuntime } from "./mobile";
import type { createNativeRuntime } from "./native";
import type { ConversationDelegation } from "../delegation/service";
import type { createProjectsRuntime } from "./projects";
import type { createHeartbeatBudget } from "./heartbeat-budget";
import type { createRegistryRuntime } from "./registry";
import type { createSessionListRuntime } from "./session-list";
import type { createSessionQueueRuntime } from "./session-queue";
import type { createSessionServicesRuntime } from "./session-services";
import type { createSessionViewsRuntime } from "./session-views";
import type { createSessionsRuntime } from "./sessions";
import type { createSocialRuntime } from "./social";
import type { createStewardsRuntime } from "./stewards";
import type { sessionCompletionNotices } from "../sessions/session-completion-notice";
import type { createSubscriptionsRuntime } from "./subscriptions";
import { HostPrivateControl, HostPrivateControlHandler } from "./support";
import type { createTasksRuntime } from "./tasks";
import type { createWebsocketRuntime } from "./websocket";
import type { createWorkspacesRuntime } from "./workspaces";
export interface ServerBindings {
  engine: HostEngine;
  desktop: DesktopSessions;
  terminals: HostTerminals;
  tasks: Awaited<ReturnType<typeof createTasksRuntime>>["tasks"];
  automationsOverride: HostAutomations | undefined;
  managed: ReturnType<typeof createWorkspacesRuntime>["managed"];
  tasksOverride: HostTasks | undefined;
  epicsOverride: HostEpics | undefined;
  epics: Awaited<ReturnType<typeof createTasksRuntime>>["epics"];
  hostNotes: HostNotes;
  composerDrafts: import("../drafts/composer-drafts").ComposerDrafts;
  assistantDraftBackups: import("../drafts/assistant-draft-backups").AssistantDraftBackups;
  sessionReminders: import("../reminders/session-reminders").SessionReminders;
  desktopImport: import("../storage/desktop-import/service").DesktopImport;
  editorDrafts: import("../editor-drafts/editor-drafts").EditorDrafts;
  sessionSearch: import("../search/session-search").SessionSearch;
  sessionFeed: import("./session-feed").SessionFeed;
  orchestrationRuns: import("../orchestration/run-state").OrchestrationRuns;
  sideThreads: import("../side-chat/side-threads").SideThreads;
  sessionImport: import("../session-import/session-import").SessionImport;
  harnessCommands: import("../harness-command/harness-command-service").HarnessCommandService;
  automations: Awaited<ReturnType<typeof createTasksRuntime>>["automations"];
  stewardsOverride: HostStewards | undefined;
  recordWorkspaceActivity: ReturnType<typeof createWorkspacesRuntime>["recordWorkspaceActivity"];
  managedWorkspaces: ReturnType<typeof createWorkspacesRuntime>["managedWorkspaces"];
  inWorkspace: ReturnType<typeof createWorkspacesRuntime>["inWorkspace"];
  startWorkspaceActivity: ReturnType<typeof createWorkspacesRuntime>["startWorkspaceActivity"];
  featureDirectory: ReturnType<typeof createDevicesRuntime>["featureDirectory"];
  devServers: DevServersService;
  server: ReturnType<typeof createHttpRuntime>["server"];
  tunnelIngress: ReturnType<typeof createHttpRuntime>["tunnelIngress"];
  providers: RemoteProvider[];
  socialOverride: SocialService | undefined;
  featureSession: Awaited<ReturnType<typeof createSessionsRuntime>>["featureSession"];
  assistant: HostAssistant;
  desktopControl: HostDesktopControl;
  featureMeta: Awaited<ReturnType<typeof createSessionsRuntime>>["featureMeta"];
  sessionRead: Awaited<ReturnType<typeof createSessionsRuntime>>["sessionRead"];
  sessionQueues: SessionQueues;
  queueSessionKnown: Awaited<ReturnType<typeof createSessionsRuntime>>["queueSessionKnown"];
  touchSessionWorkspace: ReturnType<typeof createWorkspacesRuntime>["touchSessionWorkspace"];
  hostRuns: Awaited<ReturnType<typeof createSessionQueueRuntime>>["hostRuns"];
  queueDrainer: QueueDrainer;
  resumeUpdatedTurns: Awaited<ReturnType<typeof createSessionQueueRuntime>>["resumeUpdatedTurns"];
  completionNotices: Awaited<ReturnType<typeof sessionCompletionNotices>>;
  inHost: Awaited<ReturnType<typeof createSessionsRuntime>>["inHost"];
  genericAcp: GenericAcpService;
  stewards: Awaited<ReturnType<typeof createStewardsRuntime>>["stewards"];
  conversationDesktop: ConversationDesktopRelay;
  models: ReturnType<typeof createProjectsRuntime>["models"];
  modelTransportLimits: ReturnType<typeof createProjectsRuntime>["modelTransportLimits"];
  commandService: ReturnType<typeof createCommandsRuntime>["commandService"];
  projectSessionTree: Awaited<ReturnType<typeof createSessionListRuntime>>["projectSessionTree"];
  projectSessionList: Awaited<ReturnType<typeof createSessionListRuntime>>["projectSessionList"];
  projectSessionRows: Awaited<ReturnType<typeof createSessionListRuntime>>["projectSessionRows"];
  social: Awaited<ReturnType<typeof createSocialRuntime>>["social"];
  tunnelsOverride: ExternalTunnels | undefined;
  conversationAccess: RuntimeLogAccess;
  runtimeLogAccess: RuntimeLogAccess;
  runtimeLogs: RuntimeLogsService;
  runtimeLogWaiter: RuntimeLogWaiter;
  refreshLogSources: ReturnType<typeof createDevelopmentRuntime>["refreshLogSources"];
  conversationWorkspace: ConversationWorkspaceTools;
  localSessionReference: Awaited<ReturnType<typeof createSessionsRuntime>>["localSessionReference"];
  domainDispatcher: ReturnType<typeof createRegistryRuntime>["domainDispatcher"];
  webControl: ReturnType<typeof createDevelopmentRuntime>["webControl"];
  mobileLan: MobileLanAccess;
  buildIdentity: ReturnType<typeof createWorkspacesRuntime>["buildIdentity"];
  namedProjects: Awaited<ReturnType<typeof createAssistantRuntime>>["namedProjects"];
  readSessionView: ReturnType<typeof createSessionViewsRuntime>["readSessionView"];
  transcriptPages: TranscriptPages;
  transfers: SyncTransfers;
  revisionWaits: RevisionWaits;
  sessionSourceEpoch: Awaited<ReturnType<typeof createSessionListRuntime>>["sessionSourceEpoch"];
  attachmentOwnership: AttachmentOwnership;
  questionBinding: ReturnType<typeof createSessionServicesRuntime>["questionBinding"];
  crews: HostCrews;
  touchTerminalWorkspace: ReturnType<typeof createDevicesRuntime>["touchTerminalWorkspace"];
  workspace: WorkspaceCommands;
  workspaceForOwnerRpc: ReturnType<typeof createWorkspacesRuntime>["workspaceForOwnerRpc"];
  sprints: HostSprints;
  visibleProjectForThread: ReturnType<
    typeof createAssistantNativeRuntime
  >["visibleProjectForThread"];
  environmentService: ReturnType<typeof createEnvironmentRuntime>["environmentService"];
  persistenceService: ReturnType<typeof createNativeRuntime>["persistenceService"];
  tunnels: ReturnType<typeof createMobileRuntime>["tunnels"];
  mobileTailnet: MobileLanAccess;
  desktopTls: ReturnType<typeof createMobileRuntime>["desktopTls"];
  lanDiscovery: ReturnType<typeof createMobileRuntime>["lanDiscovery"];
  nearbyRequests: ReturnType<typeof createMobileRuntime>["nearbyRequests"];
  featureClaims: ReturnType<typeof createWorkspacesRuntime>["featureClaims"];
  projectsService: ReturnType<typeof createSessionServicesRuntime>["projectsService"];
  workspacePolicy: ReturnType<typeof createWorkspacesRuntime>["workspacePolicy"];
  sprintsService: ReturnType<typeof createGitRuntime>["sprintsService"];
  gitService: ReturnType<typeof createGitRuntime>["gitService"];
  socialTransport: SocialTransport;
  withRoomProjectScope: ReturnType<typeof createAssistantDisclosureRuntime>["withRoomProjectScope"];
  conversationThreadWork: ConversationThreadWorkTools;
  assistantPorts: Awaited<ReturnType<typeof createAssistantRuntime>>["assistantPorts"];
  approveManagementOperation: ReturnType<
    typeof createManagementRuntime
  >["approveManagementOperation"];
  sharedBrowser: SessionBrowserRegistry & { recordings: BrowserRecordingService };
  studio: StudioService;
  conversationPreviews: ConversationPreviewWorkflow;
  bykitUpdater: BykitUpdater;
  headlessPages: HeadlessPages;
  browserRuntime: BrowserRuntime;
  nativeAdmissionOwner: NativeAdmissionOwner;
  roomVisibleProject: ReturnType<typeof createAssistantNativeRuntime>["roomVisibleProject"];
  visibilityAdmission: AssistantVisibilityAdmission;
  observationJournal: AssistantObservationJournal;
  roomResourceReceipts: ReturnType<typeof createAssistantNativeRuntime>["roomResourceReceipts"];
  withNativeObservationScope: ReturnType<
    typeof createAssistantDisclosureRuntime
  >["withNativeObservationScope"];
  nativeObservationGeneration: ReturnType<
    typeof createAssistantNativeRuntime
  >["nativeObservationGeneration"];
  nativeVoiceLeases: AssistantNativeVoiceLeases;
  retireNativeVoiceGenerations: ReturnType<
    typeof createAssistantDisclosureRuntime
  >["retireNativeVoiceGenerations"];
  observationHostPages: AssistantObservationHostPages;
  observationNativePages: AssistantObservationNativePages;
  observationProjectPages: AssistantObservationProjectPages;
  observationPages: AssistantObservationPages;
  withNativeSessionScope: ReturnType<
    typeof createAssistantDisclosureRuntime
  >["withNativeSessionScope"];
  executeAccountSocial: ReturnType<typeof createAssistantNativeRuntime>["executeAccountSocial"];
  roomNotebook: AssistantRoomNotebook;
  conversationManagementRuntime: ConversationManagementRuntime;
  globalServerManagement: ConversationManagementTools<string, GlobalManagementPrincipal>;
  globalAssistantManagement: ConversationManagementTools<
    ManagementAction,
    GlobalManagementPrincipal
  >;
  roomBrowser: ReturnType<typeof createAssistantNativeRuntime>["roomBrowser"];
  roomTerminals: ReturnType<typeof createAssistantNativeRuntime>["roomTerminals"];
  roomFiles: ReturnType<typeof createAssistantNativeRuntime>["roomFiles"];
  roomDevServers: ReturnType<typeof createAssistantNativeRuntime>["roomDevServers"];
  roomSessions: ConversationManagementTools<string>;
  assistantWorkspaceOwner: AssistantWorkspaceOwner;
  assistantBackgroundEffect: ReturnType<
    typeof createAssistantNativeRuntime
  >["assistantBackgroundEffect"];
  executeBackgroundEffect: ReturnType<
    typeof createAssistantNativeRuntime
  >["executeBackgroundEffect"];
  backgroundEffectStatus: ReturnType<typeof createAssistantNativeRuntime>["backgroundEffectStatus"];
  roomWorkspace: ConversationManagementTools<string>;
  workspaceTransferSource: AsyncLocalStorage<{
    valid: () => boolean;
    source: {
      deviceHash: string;
      projectCwd: string;
      installationId: string;
      registryRevision: string;
      visibilityEpoch: number;
      policyGeneration: string;
    };
  }>;
  conversationThreadCrews: ConversationThreadCrewTools;
  conversationManagement: ConversationManagementTools;
  roomProjectNotes: ConversationManagementTools<string>;
  deviceHost: DeviceHostBinding;
  devicePreviews: DevicePreviews;
  roomAttestationSigner: RoomAttestationSigner;
  roomDelegationTarget: ReturnType<typeof createAssistantNativeRuntime>["roomDelegationTarget"];
  socialPeers: SocialPeers;
  terminalLogs: RuntimeTerminalLogs;
  visibilityFence: AssistantVisibilityFence;
  mcpBridgeMetadata: ReturnType<typeof createMobileRuntime>["mcpBridgeMetadata"];
  requestWorkspaceOwner: ReturnType<typeof createWorkspacesRuntime>["requestWorkspaceOwner"];
  desktopHelper: HostDesktopHelper;
  nativeDeliveryService: ReturnType<typeof createNativeRuntime>["nativeDeliveryService"];
  nativeDevicesService: ReturnType<typeof createNativeRuntime>["nativeDevicesService"];
  nativeServiceUploads: ReturnType<typeof createNativeRuntime>["nativeServiceUploads"];
  nativeServicesService: ReturnType<typeof createNativeRuntime>["nativeServicesService"];
  modelsService: ReturnType<typeof createNativeRuntime>["modelsService"];
  nativeWorkspacesService: ReturnType<typeof createNativeRuntime>["nativeWorkspacesService"];
  crewOperation: ReturnType<typeof createNativeRuntime>["crewOperation"];
  sessionService: ReturnType<typeof createSessionServicesRuntime>["sessionService"];
  queueOperation: ReturnType<typeof createSessionServicesRuntime>["queueOperation"];
  fileService: ReturnType<typeof createGitRuntime>["fileService"];
  automationsService: ReturnType<typeof createNativeRuntime>["automationsService"];
  devServersService: ReturnType<typeof createGitRuntime>["devServersService"];
  epicsService: ReturnType<typeof createGitRuntime>["epicsService"];
  workService: ReturnType<typeof createGitRuntime>["workService"];
  stewardsService: ReturnType<typeof createNativeRuntime>["stewardsService"];
  tasksService: ReturnType<typeof createGitRuntime>["tasksService"];
  notesService: ReturnType<typeof createGitRuntime>["notesService"];
  terminalService: ReturnType<typeof createGitRuntime>["terminalService"];
  signal: ReturnType<typeof createProjectsRuntime>["signal"];
  invalidateSessionSource: Awaited<
    ReturnType<typeof createSessionListRuntime>
  >["invalidateSessionSource"];
  mcpHttp: McpHttp;
  mcpHub: McpHub;
  lifecycle: HostPrivateControlHandler | undefined;
  controls: HostPrivateControl | undefined;
  bulkHandler: ReturnType<typeof createSubscriptionsRuntime>["bulkHandler"];
  transcriptImageHandler: ReturnType<typeof createSubscriptionsRuntime>["transcriptImageHandler"];
  attachmentUploadHandler: ReturnType<typeof createSubscriptionsRuntime>["attachmentUploadHandler"];
  mobilePairing: MobilePairing;
  httpTokenHashes: WeakMap<object, { token: string; hash: string }>;
  nativeDevicesOwner: ReturnType<typeof createNativeRuntime>["nativeDevicesOwner"];
  nativeDeliveryOwner: ReturnType<typeof createNativeRuntime>["nativeDeliveryOwner"];
  nativeServicesOwner: ReturnType<typeof createNativeRuntime>["nativeServicesOwner"];
  devServerAccess: DevServerAccess;
  withWorkspaceOwner: ReturnType<typeof createWorkspacesRuntime>["withWorkspaceOwner"];
  conversationDesktopControl: ConversationDesktopControlTools;
  conversationRuntimeReads: ConversationRuntimeReadTools;
  explicitSkillNames: Awaited<ReturnType<typeof createSessionsRuntime>>["explicitSkillNames"];
  conversationStewards: ConversationStewardTools;
  conversationTaskQueue: ConversationTaskQueueTools;
  conversationDelegation: ConversationDelegation;
  conversationEpics: ConversationEpicTools;
  conversationSecrets: ConversationSecretTools;
  pullRequestWatches: PullRequestWatchEngine;
  pullRequestTools: PullRequestTools;
  pullRequests: PullRequestService;
  conversationProject: ConversationProjectTools;
  logMonitors: RuntimeLogMonitors;
  diagnostics: ResourceDiagnostics;
  workspaceOwnerDeviceId: ReturnType<typeof createWorkspacesRuntime>["workspaceOwnerDeviceId"];
  voiceCloud: VoiceCloudCredentials;
  localVoice: LocalVoiceService;
  voiceSetup: VoiceSetupService;
  voiceCallSettings: VoiceCallSettingsStore;
  voiceRelays: VoiceRealtimeRelays;
  connections: import("./assistant-connections").AssistantConnections;
  pushDevices: PushDeviceStore;
  pushNotifications: PushNotifications;
  approvals: ApprovalRegistry;
  decisionModels: DecisionModelsService;
  liveStream: LiveStreamService;
  accountPlatform: AccountPlatformRuntime;
  catalogs: ModelCatalogCache;
  handoffHistory: HandoffHistoryStore;
  heldPolls: Map<{ revoked: boolean }, string>;
  remoteChanges: RemoteChanges;
  projectChangeSnapshot: Awaited<
    ReturnType<typeof createSessionListRuntime>
  >["projectChangeSnapshot"];
  taskChangeEtag: Awaited<ReturnType<typeof createSessionListRuntime>>["taskChangeEtag"];
  gitWatches: GitWatches;
  /** Remote changes the desktop shows a notice for; read on its heartbeat. */
  remoteActivity: RemoteActivityFeed;
  invalidateSessionCopies: ReturnType<typeof createSubscriptionsRuntime>["invalidateSessionCopies"];
  invalidateModelCatalog: ReturnType<typeof createSubscriptionsRuntime>["invalidateModelCatalog"];
  withinBeat: ReturnType<typeof createHeartbeatBudget>["withinBeat"];
  providerInbox: ProviderInboxBridge;
  sessionQueueService: ReturnType<typeof createSessionServicesRuntime>["sessionQueueService"];
  scopedDesktopCall: Awaited<ReturnType<typeof createSocialRuntime>>["scopedDesktopCall"];
  desktopSigningSecret: Awaited<ReturnType<typeof createSocialRuntime>>["desktopSigningSecret"];
  crewsService: ReturnType<typeof createNativeRuntime>["crewsService"];
  bindQuestionUpload: ReturnType<typeof createSessionServicesRuntime>["bindQuestionUpload"];
  mobileIngressSecret: ReturnType<typeof createMobileRuntime>["mobileIngressSecret"];
  deviceProofGate: ReturnType<typeof createMobileRuntime>["deviceProofGate"];
  subscriptionHub: HostSubscriptionHub;
  bulkTransfers: HostBulkTransfers;
  transcriptImageGrants: TranscriptImageGrants;
  imagePreviews: ImagePreviews;
  attachmentUploadGrants: AttachmentUploadGrants;
  closing: ReturnType<typeof createHttpRuntime>["closing"];
  websocket: ReturnType<typeof createWebsocketRuntime>["websocket"];
  unsubscribeChanges: ReturnType<typeof createSubscriptionsRuntime>["unsubscribeChanges"];
  unsubscribeAuthorization: ReturnType<
    typeof createSubscriptionsRuntime
  >["unsubscribeAuthorization"];
  unsubscribeAuthority: ReturnType<typeof createSubscriptionsRuntime>["unsubscribeAuthority"];
  taskDeleted: ReturnType<typeof createSubscriptionsRuntime>["taskDeleted"];
  previousTaskDelete: ReturnType<typeof createSubscriptionsRuntime>["previousTaskDelete"];
  epicDeleted: ReturnType<typeof createSubscriptionsRuntime>["epicDeleted"];
  previousEpicDelete: ReturnType<typeof createSubscriptionsRuntime>["previousEpicDelete"];
  automationDeleted: ReturnType<typeof createSubscriptionsRuntime>["automationDeleted"];
  previousAutomationDelete: ReturnType<
    typeof createSubscriptionsRuntime
  >["previousAutomationDelete"];
  stewardDeleted: ReturnType<typeof createSubscriptionsRuntime>["stewardDeleted"];
  previousStewardDelete: ReturnType<typeof createSubscriptionsRuntime>["previousStewardDelete"];
  crewDefinitionDeleted: ReturnType<typeof createSubscriptionsRuntime>["crewDefinitionDeleted"];
  previousCrewDefinitionDeleted: ReturnType<
    typeof createSubscriptionsRuntime
  >["previousCrewDefinitionDeleted"];
  crewAgentDeleted: ReturnType<typeof createSubscriptionsRuntime>["crewAgentDeleted"];
  previousCrewAgentDeleted: ReturnType<
    typeof createSubscriptionsRuntime
  >["previousCrewAgentDeleted"];
  crewRunDeleted: ReturnType<typeof createSubscriptionsRuntime>["crewRunDeleted"];
  previousCrewRunDeleted: ReturnType<typeof createSubscriptionsRuntime>["previousCrewRunDeleted"];
  assistantKeepAwake: HostAssistantKeepAwake;
  managedAssistantSessions: Awaited<
    ReturnType<typeof createAssistantRuntime>
  >["managedAssistantSessions"];
  previousOwnerInstructions: Awaited<
    ReturnType<typeof createAssistantRuntime>
  >["previousOwnerInstructions"];
  xBrowser: XBrowserSessions;
  requests: OpenRequests;
  observationCoverage: ReturnType<typeof createAssistantNativeRuntime>["observationCoverage"];
}
