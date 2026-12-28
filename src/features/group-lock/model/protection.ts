/**
 * Everything known about groups and projects that decides whether a project is protected. Projects
 * go by a name (a rail path key here, a project id on a Host); one folder can have several names.
 */
export type ProtectionFacts = {
  /** Groups that are hidden or locked themselves. */
  own: ReadonlySet<string>;
  /** Group and project: the project is the root of the group's workspace on some computer. */
  roots: readonly (readonly [string, string])[];
  /** Project and group: the project is filed in the group. */
  filings: readonly (readonly [string, string])[];
  /** Group and group: the first is nested in the second, where its root has no name here. */
  parents?: readonly (readonly [string, string])[];
  /** Two names of one folder: another path to it, or its path before a rename. */
  sameFolder?: readonly (readonly [string, string])[];
};

export type Protection = {
  groupIds: ReadonlySet<string>;
  /** Every known name of the protected projects. */
  names: ReadonlySet<string>;
};

const NOTHING_PROTECTED: Protection = { groupIds: new Set(), names: new Set() };

/** Gives every name of one folder the same key. */
export function folderKeys(
  sameFolder: readonly (readonly [string, string])[],
): (name: string) => string {
  const next = new Map<string, string>();
  const find = (name: string): string => {
    let key = name;
    for (let up = next.get(key); up !== undefined; up = next.get(key)) key = up;
    return key;
  };
  for (const [a, b] of sameFolder) {
    const [from, to] = [find(a), find(b)];
    if (from !== to) next.set(from, to);
  }
  return find;
}

/**
 * The one answer to what is protected: a project is, when any of its names is filed in or the root
 * of a protected group; a group is, when it is hidden or locked itself or any of its roots is filed
 * in such a group. Where a project is shown never decides it.
 */
export function protectionOf(facts: ProtectionFacts): Protection {
  if (facts.own.size === 0) return NOTHING_PROTECTED;
  const { roots, filings, parents = [], sameFolder = [] } = facts;
  const folderOf = folderKeys(sameFolder);
  const add = (map: Map<string, Set<string>>, key: string, value: string) =>
    map.get(key)?.add(value) ?? map.set(key, new Set([value]));

  const filedIn = new Map<string, Set<string>>();
  for (const [name, groupId] of filings) add(filedIn, folderOf(name), groupId);
  const rootOf = new Map<string, Set<string>>();
  for (const [groupId, name] of roots) add(rootOf, folderOf(name), groupId);

  // Only an ordinary group holds workspaces, so one level is all there is.
  const workspaces = new Set(roots.map(([groupId]) => groupId));
  const holds = (groupId: string) => facts.own.has(groupId) && !workspaces.has(groupId);
  const groupIds = new Set(facts.own);
  for (const [groupId, parentId] of parents) if (holds(parentId)) groupIds.add(groupId);
  for (const [folder, rooted] of rootOf)
    if ([...(filedIn.get(folder) ?? [])].some(holds)) rooted.forEach((id) => groupIds.add(id));

  const folders = new Set<string>();
  for (const holders of [filedIn, rootOf])
    for (const [folder, holding] of holders)
      if ([...holding].some((groupId) => groupIds.has(groupId))) folders.add(folder);
  const names = new Set<string>();
  const check = (name: string) => void (folders.has(folderOf(name)) && names.add(name));
  for (const [name] of filings) check(name);
  for (const [, name] of roots) check(name);
  for (const pair of sameFolder) pair.forEach(check);
  return { groupIds, names };
}
