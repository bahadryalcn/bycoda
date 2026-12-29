import { pathKey } from "../../../shared/lib/paths";
import {
  ModelRoutingScopeSchema,
  type ModelRoutingScope,
} from "../../../shared/model/host-contracts/model-routing";
import { modelRoutingProjectKey } from "../../../shared/model/modelRoutingPools";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupAncestorIds,
  projectGroupIdsToExpand,
  type ProjectGroup,
} from "./projectGroups";
import { knownProjectPaths, notifyProjectPathsChanged } from "./recents";

// Synced across computers by project sync id (`projectKind` sync table).
const KINDS_KEY = "bycoda.projectKinds";

/** Every project's own tag keyed by `pathKey(path)`, or `undefined` when they cannot be read. */
export function readProjectKinds(): Record<string, ModelRoutingScope> | undefined {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KINDS_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const kinds: Record<string, ModelRoutingScope> = {};
    for (const [rawKey, value] of Object.entries(parsed)) {
      const kind = ModelRoutingScopeSchema.safeParse(value);
      if (!kind.success) continue;
      const key = pathKey(rawKey);
      if (!(key in kinds) || rawKey === key) kinds[key] = kind.data;
    }
    return kinds;
  } catch {
    return undefined;
  }
}

function loadKinds(): Record<string, ModelRoutingScope> {
  return readProjectKinds() ?? {};
}

/** The project's own tag; `undefined` when untagged (it may still inherit its group's). */
export function projectKind(path: string): ModelRoutingScope | undefined {
  return loadKinds()[pathKey(path)];
}

/**
 * Tags a project, or clears its own tag with `undefined`. False when the tags cannot be saved, or
 * cannot be read: writing then would drop every other project's tag.
 */
export function setProjectKind(path: string, kind: ModelRoutingScope | undefined): boolean {
  const kinds = readProjectKinds();
  if (!kinds) return false;
  if (kind) kinds[pathKey(path)] = kind;
  else delete kinds[pathKey(path)];
  try {
    localStorage.setItem(KINDS_KEY, JSON.stringify(kinds));
  } catch {
    return false;
  }
  notifyProjectPathsChanged();
  return true;
}

/** The first tag among these groups, given nearest first. */
function nearestKind(
  ids: readonly string[],
  groups: readonly ProjectGroup[],
): ModelRoutingScope | undefined {
  const byId = new Map(groups.map((group) => [group.id, group]));
  return ids.map((id) => byId.get(id)?.kind).find((kind) => kind !== undefined);
}

/** The tag a workspace inherits from the group it sits in. */
export function inheritedGroupKind(
  groupId: string,
  groups: readonly ProjectGroup[] = loadProjectGroups(),
  assignments: Record<string, string> = loadProjectGroupAssignments(),
): ModelRoutingScope | undefined {
  return nearestKind(projectGroupAncestorIds(groupId, groups, assignments), groups);
}

/**
 * The tag a project inherits from where it is filed, then from the group above. The tag picks
 * which accounts the project may use, so being a workspace's root never adds or replaces one:
 * only the owner's own filing and tags do, whatever the order of the groups.
 */
export function inheritedProjectKind(
  path: string,
  groups: readonly ProjectGroup[] = loadProjectGroups(),
  assignments: Record<string, string> = loadProjectGroupAssignments(),
): ModelRoutingScope | undefined {
  return nearestKind(projectGroupIdsToExpand(path, groups, assignments), groups);
}

/**
 * Every tagged project's scope: its own tag, else the one it inherits, keyed the way the Host
 * reads it (`modelRoutingProjectKey`). Projects without either are absent.
 */
export function effectiveProjectKinds(): Record<string, ModelRoutingScope> {
  const own = loadKinds();
  const assignments = loadProjectGroupAssignments();
  const groups = loadProjectGroups();
  const paths = new Map<string, string>();
  for (const path of [...knownProjectPaths(), ...Object.keys(assignments), ...Object.keys(own)])
    paths.set(pathKey(path), path);
  const out: Record<string, ModelRoutingScope> = {};
  for (const [key, path] of paths) {
    const kind = own[key] ?? inheritedProjectKind(path, groups, assignments);
    if (kind) out[modelRoutingProjectKey(path)] = kind;
  }
  return out;
}
