import type { ProjectLinks } from "../../../features/projects/model/projectRepositories";
import { isRemoteProjectPath, sameProjectPath } from "../../../features/projects/model/recents";

/**
 * Where "New session" starts for the open project. A repository that is on several computers is
 * one project to the user, so a new session starts on this computer's copy while the other
 * computer's copy is open, as long as this computer's copy is not locked away. Otherwise it
 * starts on the open copy. The "Run on" picker stays the way to choose another computer.
 */
export function newSessionProject(
  project: string,
  links: ProjectLinks,
  isLocked: (path: string) => boolean,
): string {
  if (!isRemoteProjectPath(project)) return project;
  const here = links.copiesOf(project).find((copy) => !isRemoteProjectPath(copy));
  if (!here || sameProjectPath(here, project) || isLocked(here)) return project;
  return here;
}
