/** Public sessions contract; exports stay explicit to preserve load isolation. */
export {
  MAX_FOLDER_DEPTH,
  addSessionToFolder,
  arrangeFolderSessions,
  canMoveFolder,
  createFolderWithSessions,
  dissolveFolder,
  folderAccent,
  folderDepth,
  loadSessionFolders,
  moveFolder,
  rebaseSessionFolderSettings,
  removeSessionFromFolder,
  renameFolder,
  reorderSessionFolders,
  saveSessionFolders,
  setFolderBackground,
  setFolderColor,
  setFolderCustomColor,
  setFolderIcon,
} from "../model/sessionFolders";
export type { FolderMoveTarget, SessionFolder } from "../model/sessionFolders";
export { refreshSessionLayout } from "../model/sessionOrganizationSync";
