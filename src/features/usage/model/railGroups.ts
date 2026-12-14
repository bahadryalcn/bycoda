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
  // The lookup owns a snapshot of assignments. A new snapshot starts with an empty cache.
  const owners = new Map<string, ReturnType<UsageGroupLookup>>();
  return (project) => {
    const cached = owners.get(project);
    if (cached !== undefined) return cached;
    const id = projectOwnerGroupId(project, groups, assignments);
    const name = id ? labels.get(id) : undefined;
    const owner = id && name ? { id, name } : null;
    if (owners.size >= 2048) owners.clear();
    owners.set(project, owner);
    return owner;
  };
}
