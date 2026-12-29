/** Public connections contract; exports stay explicit to preserve load isolation. */
export { classifyCommandFailure } from "../model/remoteCommandRetry";
export {
  bindStoredAdoptedImageReaders,
  cachedRemoteCapabilities,
  cachedRemotePlatform,
  cachedRemoteSessionSummaries,
  cachedRemoteSessionSummary,
  describeRemoteHost,
  loadRemoteBlock,
  loadRemoteCapabilities,
  loadRemoteHistoryPage,
  loadRemoteSession,
  remoteMachineFor,
  remotePendingWorktree,
  remoteRequest,
  remoteSessionFor,
  remoteTabBindingsReadable,
  remoteTabCwd,
  requestMachineEdit,
  sessionAccessForMachine,
  subscribeRemoteCapabilities,
  useRemoteMachines,
} from "../model/connections";
export { machineLabel } from "../model/machineIdentity";
export { boundDraftSessionIds, createRemoteDraftReporter } from "../model/remoteDraftPresence";
export { machineSupportsLazyHistory } from "../model/remoteSessionSnapshotCache";
