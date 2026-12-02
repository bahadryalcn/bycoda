/** Public sessions contract; exports stay explicit to preserve load isolation. */
export {
  countSessionsByProject,
  deleteSession,
  deleteSessionsByProject,
  getSession,
  listSessionsByProject,
  loadWorkspaceSnapshot,
  setSessionArchived,
  setSessionPinned,
  updateOwnedSessionMetadata,
} from "../data/sessionStore";
export type { SessionSummary } from "../data/sessionStore";
