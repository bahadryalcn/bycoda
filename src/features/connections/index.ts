/** Public types and optional surface loaders. Runtime contracts are declared below. */
export type * as remoteAttachmentsApi from "./public/remoteAttachments";
export type {
  DesktopConcealedGroups,
  DesktopProjectDirectory,
  HostCommand,
  HostProject,
  HostSession,
  RemoteMachine,
  RemoteProvider,
} from "./model/protocol";
export type { RemoteDataState } from "./model/remoteDataState";
export type { CapturedRemoteSessionActions } from "./model/remoteSessionActions";
export type { HostSessionBinding } from "./model/sessionExecutionBinding";
export type * as modelBundledHostStatusApi from "./public/bundledHostStatus";
export type * as modelConnectionsApi from "./public/connections";
export type * as modelDraftTargetApi from "./public/draftTarget";
export type * as modelHostFeatureClientApi from "./public/hostFeatureClient";
export type * as modelServerInventoryApi from "./public/serverInventory";
export type * as modelLocalHostApi from "./public/localHost";
export type * as modelLocalHostServiceApi from "./public/localHostService";
export type * as modelLocalSyncApi from "./public/localSync";
export type * as modelMachineFolderPickApi from "./public/machineFolderPick";
export type * as adoptedStoppingApi from "./public/adoptedStopping";
export type * as modelLocalHostRetryApi from "./public/localHostRetry";
export type * as modelProjectAppearanceApi from "./public/projectAppearance";
export type * as modelProjectClonesApi from "./public/projectClones";
export type * as modelProtocolApi from "./public/protocol";
export type * as modelQueueStateApi from "./public/queueState";
export type * as modelRemoteCapabilitiesApi from "./public/remoteCapabilities";
export type * as modelRemoteCommandsApi from "./public/remoteCommands";
export type * as modelRemoteFailureApi from "./public/remoteFailure";
export type * as modelRemotePreviewApi from "./public/remotePreview";
export type * as modelTransientFailureApi from "./public/transientFailure";
export type * as modelRemoteHealthApi from "./public/remoteHealth";
export type * as modelMachineAvailabilityApi from "./public/machineAvailability";
export type * as modelRemoteMachineChannelApi from "./public/remoteMachineChannel";
export type * as modelRemoteProjectsApi from "./public/remoteProjects";
export type * as remoteProjectDefaultsApi from "./public/remoteProjectDefaults";
export type * as modelUseRemoteProjectApi from "./public/useRemoteProject";
export type * as modelUseReloadOnReconnectApi from "./public/useReloadOnReconnect";
export type * as modelRemoteSessionActionsApi from "./public/remoteSessionActions";
export type * as modelServerTerminalRestoreStateApi from "./public/serverTerminalRestoreState";
export type * as modelSessionExecutionBindingApi from "./public/sessionExecutionBinding";
export type * as modelUseRemoteSessionBindingApi from "./public/useRemoteSessionBinding";
export type * as modelUseHostSessionBindingApi from "./public/useHostSessionBinding";
export type * as modelSessionExecutionClientApi from "./public/sessionExecutionClient";
export type * as uiSettingsHostsApi from "./public/settingsHosts";
export type * as modelUseSharedLocalQueuesApi from "./public/useSharedLocalQueues";
export type * as modelWorkspaceUrlsApi from "./public/workspaceUrls";
export type * as modelUnsentMessageStoreApi from "./public/unsentMessageStore";
export type * as uiConnectionsSettingsApi from "./public/ConnectionsSettings";
export type * as uiHostModelSourceApi from "./public/HostModelSource";
export type * as uiLocalHostDownNoticeApi from "./public/LocalHostDownNotice";
export type * as uiRemoteActionErrorApi from "./public/RemoteActionError";
export type * as uiRemoteLoadErrorApi from "./public/RemoteLoadError";
export type * as uiMachineUnavailableApi from "./public/MachineUnavailable";
export type * as uiRemoteSessionApi from "./public/RemoteSession";
export type * as uiSessionMachinePickerApi from "./public/SessionMachinePicker";
export type * as modelSessionMachineTargetApi from "./public/sessionMachineTarget";
export type * as uiSharedQueueRecoveryNoticeApi from "./public/SharedQueueRecoveryNotice";
export type * as uiUnreachableMachinesNoticeApi from "./public/UnreachableMachinesNotice";

export type * as headlessApi from "./public/headless";
export type * as delegatedRuns from "./public/delegatedRuns";
export type * as uiDelegatedSessionRequestsApi from "./public/DelegatedSessionRequests";

export const loadServerSnippets = () => import("./ui/ServerSnippets");
