import {
  loadProjectGroups,
  projectGroupWorkspaceRoot,
  releaseProjectFiling,
  removeProjectGroupAssignment,
} from "../../projects/public/projectGroups";
import { forgetProject, type RecentProject } from "../../projects/public/recents";
import { pathKey } from "../../../shared/lib/paths";
import { forgetSeenProject } from "./syncGroups";
import { forgetProjectId } from "./syncProjects";

/**
 * Takes a project whose data was removed off this computer's rail. This is not a choice to unfile
 * it elsewhere, so no Host may read the missing filing as a removal, now or when the project is
 * opened again. Call it inside a privacy mutation: the rail entry goes before the filing, so the
 * project never shows unfiled. A failed save stops the rest, and the owner can try again.
 */
export function purgeProject(path: string): RecentProject[] {
  const key = pathKey(path);
  // A root with its own workspace file here keeps its id, so it keeps syncing its filing.
  const keepsSyncing = loadProjectGroups().some((group) => {
    const root = group.workspaceFile && projectGroupWorkspaceRoot(group);
    return !!root && pathKey(root) === key;
  });
  if (keepsSyncing) return forgetProject(path);
  // A filing that stays (a synced workspace's root, or one whose removal fails below) must not
  // replace a later move on another computer.
  const undo = [releaseProjectFiling(path)];
  let remaining: RecentProject[];
  try {
    forgetSeenProject(path);
    undo.push(forgetProjectId(path));
    remaining = forgetProject(path);
  } catch (error) {
    for (const restore of undo) restore();
    throw error;
  }
  removeProjectGroupAssignment(path);
  return remaining;
}
