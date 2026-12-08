/** Public connections contract; exports stay explicit to preserve load isolation. */
export { classifyCommandFailure } from "../model/remoteCommandRetry";
export {
  bindStoredAdoptedImageReaders,
  cachedRemoteCapabilities,
  cachedRemotePlatform,
  cachedRemoteSessionSummaries,
  describeRemoteHost,
  loadRemoteBlock,
  loadRemoteCapabilities,
  loadRemoteHistoryPage,
  loadRemoteSession,
  remoteMachineFor,
  remotePendingWorktree,
  remoteRequest,
  remoteSessionFor,
  remoteTabCwd,
  requestMachineEdit,
  sessionAccessForMachine,
  useRemoteMachines,
} from "../model/connections";
export { machineLabel } from "../model/machineIdentity";
export { boundDraftSessionIds, createRemoteDraftReporter } from "../model/remoteDraftPresence";
export { machineSupportsLazyHistory } from "../model/remoteSessionSnapshotCache";
