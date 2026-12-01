/** Public projects contract; exports stay explicit to preserve load isolation. */
export {
  assignProjectsToNamedGroup,
  isNamedGroupTarget,
  isWorkspaceProjectGroup,
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupAncestorIds,
  projectGroupIdsToExpand,
  projectGroupIncludesWorkspaceRoot,
  projectGroupTree,
  projectGroupWorkspaceRoot,
  projectGroupWorkspaceRootKeys,
  projectOwnerGroupId,
  reorderProjectGroups,
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "../model/projectGroups";
export type { ProjectGroup } from "../model/projectGroups";
