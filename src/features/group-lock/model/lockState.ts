import { pathKey } from "../../../shared/lib/paths";
import {
  projectGroupIdForPath,
  projectGroupWorkspaceRoot,
  type ProjectGroup,
} from "../../projects/model/projectGroups";
import { protectionOf } from "./protection";

/**
 * Which groups are open right now. Only the ids of groups the password has
 * opened are kept; everything lockable and not listed is locked. This is the
 * single place that decides what "locked" means, so the rail, pickers,
 * search and notifications cannot disagree.
 */
export type UnlockedGroups = ReadonlySet<string>;

export type LockAction =
  | { type: "unlock"; groupIds: readonly string[] }
  | { type: "lock"; groupIds: readonly string[] }
  | { type: "lockAll" }
  /** Another window or the saved state says exactly these are open. */
  | { type: "replace"; groupIds: readonly string[] };

export function lockReducer(state: UnlockedGroups, action: LockAction): UnlockedGroups {
  switch (action.type) {
    case "unlock":
      return new Set([...state, ...action.groupIds]);
    case "lock": {
      const next = new Set(state);
      for (const id of action.groupIds) next.delete(id);
      return next;
    }
    case "lockAll":
      return new Set();
    case "replace":
      return new Set(action.groupIds);
  }
}

/** Groups that start open: none when locking again at launch is on. */
export function initialUnlocked(relockOnLaunch: boolean, saved: readonly string[]): UnlockedGroups {
  return relockOnLaunch ? new Set() : new Set(saved);
}

export type LockInputs = {
  groups: readonly ProjectGroup[];
  assignments: Record<string, string>;
  hasPassword: boolean;
  unlocked: UnlockedGroups;
  /** Groups hidden from the entire UI, independently of password locking. */
  hiddenGroupIds?: ReadonlySet<string>;
};

export type LockSnapshot = {
  lockedGroupIds: ReadonlySet<string>;
  /** `pathKey` of every project that sits in a locked group. */
  lockedProjectKeys: ReadonlySet<string>;
};

export const NOTHING_LOCKED: LockSnapshot = {
  lockedGroupIds: new Set(),
  lockedProjectKeys: new Set(),
};

/** Without a password nothing can be unlocked, so nothing is locked. */
export function isGroupLocked(
  group: ProjectGroup,
  hasPassword: boolean,
  unlocked: UnlockedGroups,
): boolean {
  return hasPassword && group.lockable === true && !unlocked.has(group.id);
}

/** What is protected on this computer, from its own groups and from what sync learned about them. */
export function computeLockSnapshot(inputs: LockInputs): LockSnapshot {
  const own = new Set(
    inputs.groups
      .filter(
        (group) =>
          inputs.hiddenGroupIds?.has(group.id) ||
          isGroupLocked(group, inputs.hasPassword, inputs.unlocked),
      )
      .map((group) => group.id),
  );
  if (own.size === 0) return NOTHING_LOCKED;
  const roots: [string, string][] = [];
  const filings: [string, string][] = Object.entries(inputs.assignments);
  for (const group of inputs.groups) {
    for (const key of rootKeys(group)) roots.push([group.id, key]);
    for (const known of Object.values(group.elsewhere ?? {}))
      for (const key of known.members) filings.push([key, group.id]);
  }
  const parents = inputs.groups.flatMap((group) =>
    groupParentsElsewhere(group).map((parentId) => [group.id, parentId] as const),
  );
  const { groupIds, names } = protectionOf({ own, roots, filings, parents });
  return { lockedGroupIds: groupIds, lockedProjectKeys: names };
}

/** Every root of the workspace. One linked to a folder here can have others on other computers. */
function rootKeys(group: ProjectGroup): string[] {
  return [
    ...[projectGroupWorkspaceRoot(group), group.syncedWorkspace?.path].flatMap((root) =>
      root ? [pathKey(root)] : [],
    ),
    ...Object.values(group.elsewhere ?? {}).flatMap((known) => known.roots),
  ];
}

/** The groups that hold `group` where its root is not on this rail, so no filing here says so. */
function groupParentsElsewhere(group: ProjectGroup): string[] {
  const { path, parentId } = group.syncedWorkspace ?? {};
  return [
    ...(parentId && !path ? [parentId] : []),
    ...Object.values(group.elsewhere ?? {}).flatMap((known) => known.parents),
  ];
}

/** Every group that holds `group`, on any computer; the rail shows it in one of them at most. */
export function groupParents(group: ProjectGroup, assignments: Record<string, string>): string[] {
  const filed = rootKeys(group).flatMap((key) => assignments[key] ?? []);
  return [...new Set([...filed, ...groupParentsElsewhere(group)])].filter((id) => id !== group.id);
}

export function isProjectLockedIn(snapshot: LockSnapshot, path: string): boolean {
  return snapshot.lockedProjectKeys.size > 0 && snapshot.lockedProjectKeys.has(pathKey(path));
}

/** The items whose project is not in a locked group. */
export function visibleProjects<T>(
  snapshot: LockSnapshot,
  items: readonly T[],
  pathOf: (item: T) => string,
): T[] {
  if (snapshot.lockedProjectKeys.size === 0) return [...items];
  return items.filter((item) => !isProjectLockedIn(snapshot, pathOf(item)));
}

/** The group a project sits in, if the project is locked. */
export function lockedGroupOf(
  snapshot: LockSnapshot,
  path: string,
  assignments: Record<string, string>,
): string | undefined {
  const id = projectGroupIdForPath(path, assignments);
  return id && snapshot.lockedGroupIds.has(id) ? id : undefined;
}
