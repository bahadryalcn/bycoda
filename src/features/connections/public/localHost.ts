/** This computer's Host as the machine behind local projects: session index and project owners. */
export {
  ensureLocalHost,
  ensureLocalHostProject,
  localHostIndexed,
  localHostRequest,
  rebaseLocalHostProject,
  refreshLocalHostSessions,
  startLocalHostIndex,
  whenLocalHostIndexed,
  localHostIncomplete,
} from "../model/localHost";
export {
  forgetLocalHostSession,
  isLocalProjectCwd,
  localHostIdentity,
  localHostMachine,
  localHostProject,
  localHostRevision,
  localHostSessionRow,
  localHostSessionRows,
  patchLocalHostSession,
  sameLocalHostFolder,
  subscribeLocalHost,
} from "../model/localHostState";
export type { LocalHostIdentity, LocalHostSessionRow } from "../model/localHostState";
