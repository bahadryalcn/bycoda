import { workFolderKey } from "../../domains/projects/work-visibility";

/**
 * Whether a desktop `organization.read` page lists the Host project folder. The desktop reports
 * paths with forward slashes while a Host row may keep backslashes, a trailing slash or another
 * drive-letter case, so both sides compare by the folder key.
 */
export function organizationPageListsProject(
  items: ReadonlyArray<{ cwd?: string }>,
  projectCwd: string,
): boolean {
  const key = workFolderKey(projectCwd);
  return items.some((item) => typeof item.cwd === "string" && workFolderKey(item.cwd) === key);
}
