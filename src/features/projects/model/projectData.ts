import { projectKey } from "../../../shared/lib/paths";
import { clearProjectLogo } from "./projectLogos";
import { clearProjectChatBackground } from "./chatBackground";
import {
  clearProjectChatBackgroundSetting,
  rebaseProjectChatBackgroundSetting,
} from "./projectChatBackground";
import { normalizeProjectPath } from "./recents";
import {
  countSessionsByProject,
  deleteSessionsByProject,
} from "../../sessions/public/sessionStore";
import {
  clearTabGroupSettings,
  rebaseProjectTabGroupSettings,
} from "../../workspace/model/tabGroups";
import { rebaseProjectGroupAssignment } from "./projectGroups";
import {
  rebaseAdditionalDirs,
  rebaseProjectRepositorySettings,
  removeAdditionalDirs,
} from "./additionalDirs";
import { rebaseSessionFolderSettings } from "../../sessions/public/sessionFolders";
import {
  clearProjectProviders,
  rebaseProjectProviders,
} from "../../sessions/public/projectProviders";
import {
  clearProjectSidebarTab,
  rebaseProjectSidebarTab,
} from "../../settings/public/projectSidebarTab";

/** Saved chats filed under this project, so the confirm prompt can count them. */
export function projectSessionCount(path: string): Promise<number> {
  return countSessionsByProject(path);
}

/**
 * Everything we persist for a project except its rail entry and filing: saved chats plus its rail
 * appearance. `purgeProject` removes those two together, so the project never shows unfiled.
 */
export async function removeProjectData(path: string): Promise<void> {
  const normalized = normalizeProjectPath(path);
  const key = projectKey(normalized);
  // Keep the project visible and retryable if its conversations could not be
  // read or removed. A failed read is not an empty project.
  await deleteSessionsByProject(normalized);
  // Drops the copied image from app data; the localStorage entry goes with it.
  await clearProjectLogo(key).catch(() => undefined);
  await clearProjectChatBackground(key).catch(() => undefined);
  clearProjectChatBackgroundSetting(key);
  clearTabGroupSettings(key);
  removeAdditionalDirs(normalized);
  clearProjectProviders(key);
  clearProjectSidebarTab(normalized);
}

/**
 * Move local project settings after the filesystem resolver finds a rename. `rootProjectId` is
 * the new path's sync id, for a synced workspace whose root moved.
 */
export async function rebaseProjectData(
  from: string,
  to: string,
  rootProjectId?: string,
): Promise<void> {
  const oldKey = projectKey(normalizeProjectPath(from));
  const newKey = projectKey(normalizeProjectPath(to));
  rebaseProjectGroupAssignment(from, to, rootProjectId);
  rebaseProjectTabGroupSettings(from, to);
  rebaseAdditionalDirs(from, to);
  rebaseProjectRepositorySettings(from, to);
  rebaseProjectChatBackgroundSetting(oldKey, newKey);
  rebaseSessionFolderSettings(from, to, true);
  rebaseProjectProviders(oldKey, newKey);
  rebaseProjectSidebarTab(from, to);
}
