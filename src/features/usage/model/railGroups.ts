import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupTree,
  projectOwnerGroupId,
} from "../../projects/model/projectGroups";
import type { UsageGroupLookup } from "./usageOverview";

/** Looks up the rail group or workspace a folder belongs to, as of this call. */
export function railGroupLookup(): UsageGroupLookup {
  const groups = loadProjectGroups();
  const assignments = loadProjectGroupAssignments(groups);
  const labels = new Map(
    projectGroupTree(groups, assignments).map(({ group, label }) => [group.id, label]),
  );
  return (project) => {
    const id = projectOwnerGroupId(project, groups, assignments);
    const name = id ? labels.get(id) : undefined;
    return id && name ? { id, name } : null;
  };
}
