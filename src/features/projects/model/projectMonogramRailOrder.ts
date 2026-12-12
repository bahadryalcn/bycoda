import { orderProjectGroupMembers, type ProjectGroup } from "./projectGroups";
import type { MonogramPeer } from "./projectMonogram";

type RailPath = { path: string };

export type RailMonogramGroup = {
  group: ProjectGroup;
  parentId?: string | null;
  items: readonly RailPath[];
  workspaceItems: readonly RailPath[];
};

/**
 * Names and explicit colors in the order the rail shows them: pinned projects, then each
 * top-level group (header, its members in saved order with nested groups in place, workspace
 * rows), then ungrouped projects. Monograms are assigned along this list so neighbors differ.
 */
export function railMonogramPeers(input: {
  pinned: readonly RailPath[];
  groups: readonly RailMonogramGroup[];
  ungrouped: readonly RailPath[];
  projectPeer: (path: string) => MonogramPeer;
  groupPeer: (group: ProjectGroup) => MonogramPeer;
  projectIdForPath?: (path: string) => string | undefined;
}): MonogramPeer[] {
  const peers: MonogramPeer[] = [];
  const byId = new Map(input.groups.map((entry) => [entry.group.id, entry]));
  const visited = new Set<string>();
  const addProjects = (items: readonly RailPath[]) => {
    for (const item of items) peers.push(input.projectPeer(item.path));
  };
  const addGroup = (entry: RailMonogramGroup) => {
    if (visited.has(entry.group.id)) return;
    visited.add(entry.group.id);
    peers.push(input.groupPeer(entry.group));
    const childIds = input.groups
      .filter((child) => child.parentId === entry.group.id)
      .map((child) => child.group.id);
    const byPath = new Map(entry.items.map((item) => [item.path, item]));
    const members = orderProjectGroupMembers(
      entry.items.map((item) => item.path),
      childIds,
      entry.group.memberOrder,
      input.projectIdForPath,
    );
    for (const member of members) {
      if (member.kind === "project") {
        const item = byPath.get(member.id);
        if (item) peers.push(input.projectPeer(item.path));
      } else {
        const child = byId.get(member.id);
        if (child) addGroup(child);
      }
    }
    addProjects(entry.workspaceItems);
  };
  addProjects(input.pinned);
  for (const entry of input.groups) if (!entry.parentId) addGroup(entry);
  addProjects(input.ungrouped);
  return peers;
}
