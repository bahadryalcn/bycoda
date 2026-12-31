import type { DesktopConcealedGroups, DesktopProjectDirectory } from "../../connections";
import { getGroupLockView } from "../../group-lock/model/groupLock";
import { concealmentKnown } from "../../group-lock/public/projectConcealment";
import {
  computeLockSnapshot,
  NOTHING_LOCKED,
  type LockSnapshot,
} from "../../group-lock/model/lockState";
import { pathKey, projectKey } from "../../../shared/lib/paths";
import { projectDisplayName } from "./projectNames";
import {
  loadTabGroupLabels,
  loadTabGroupColors,
  loadTabGroupCustomColors,
  resolveExplicitTabGroupColor,
} from "../../workspace/model/tabGroups";
import { normalizeProjectMascotName, projectMascot } from "./projectMascots";
import {
  assignProjectMonograms,
  loadProjectMonogramVariants,
  type MonogramPeer,
} from "./projectMonogram";
import {
  loadProjectGroupAssignments,
  orderProjectGroupMembers,
  projectGroupColor,
  projectGroupExplicitColor,
  projectGroupParentId,
  projectGroupWorkspaceRoot,
  type ProjectGroup,
} from "./projectGroups";
import {
  isLocalProject,
  loadArchivedProjects,
  loadPinnedProjects,
  loadRecents,
  projectRailItems,
} from "./recents";
import { folderAccent, loadSessionFolders } from "../../sessions/public/sessionFolders";
import { loadSessionOrder } from "../../sessions/public/sessionOrder";
import { projectIdForPath } from "../../sync/public/projectIds";
import { DIRECTORY_STORAGE_PREFIXES, directoryStorageGeneration } from "./directoryStorageSignal";

/** Projects the desktop can already show; this does not unlock or change any group. */
export function projectMobileDirectory(input: {
  paths: readonly string[];
  groups: readonly ProjectGroup[];
  assignments: Record<string, string>;
  lock: LockSnapshot;
  /** Groups the owner hid; they are listed by name only, apart from password-locked ones. */
  hiddenGroupIds?: ReadonlySet<string>;
  labels?: Record<string, string>;
  /** Rail pins; only ungrouped projects show as pinned, as on the desktop rail. */
  pinned?: readonly string[];
}): DesktopProjectDirectory {
  const labels = input.labels ?? loadTabGroupLabels();
  const colors = loadTabGroupColors();
  const customColors = loadTabGroupCustomColors();
  const groups = input.groups.filter((group) => !input.lock.lockedGroupIds.has(group.id));
  const groupIds = new Set(groups.map((group) => group.id));
  const workspaceGroups = new Map(
    groups.flatMap((group) => {
      const root = projectGroupWorkspaceRoot(group);
      return root ? [[pathKey(root), group.id] as const] : [];
    }),
  );
  const seen = new Set<string>();
  const pinned = new Set((input.pinned ?? []).map(pathKey));
  const projects: DesktopProjectDirectory["projects"] = [];
  const paths = [
    ...input.paths,
    ...groups.flatMap((group) => {
      const root = projectGroupWorkspaceRoot(group);
      return root ? [root] : [];
    }),
  ];
  const monogramPeers: MonogramPeer[] = [];
  for (const cwd of paths) {
    const key = pathKey(cwd);
    if (!isLocalProject(cwd) || input.lock.lockedProjectKeys.has(key)) continue;
    monogramPeers.push({
      name: projectDisplayName(cwd, labels),
      color: resolveExplicitTabGroupColor(projectKey(cwd), colors, customColors),
    });
  }
  for (const group of groups) {
    if (group.name.trim()) {
      monogramPeers.push({ name: group.name, color: projectGroupExplicitColor(group) });
    }
  }
  const monograms = assignProjectMonograms(monogramPeers, loadProjectMonogramVariants());
  const monogramFor = (name: string) =>
    monograms.get(name.trim().toLowerCase() || "project") ??
    assignProjectMonograms([name]).get(name.trim().toLowerCase() || "project")!;
  for (const cwd of paths) {
    const key = pathKey(cwd);
    if (!isLocalProject(cwd) || seen.has(key) || input.lock.lockedProjectKeys.has(key)) continue;
    seen.add(key);
    // A workspace header stands for its root, so the root belongs to that group; the
    // root's own assignment says which group the workspace is nested in.
    const assigned = workspaceGroups.get(key) ?? input.assignments[key];
    const folders = loadSessionFolders(cwd, true).map(
      ({
        id,
        name,
        sessionIds,
        collapsed,
        ordered,
        parentId,
        pinned,
        colorIndex,
        customColor,
        icon: folderIconName,
      }) => {
        const resolvedIconName = normalizeProjectMascotName(folderIconName);
        const glyph = resolvedIconName ? projectMascot(id, resolvedIconName) : null;
        return {
          id,
          name,
          sessionIds,
          collapsed,
          ordered,
          parentId,
          pinned,
          color: folderAccent(colorIndex, customColor),
          ...(glyph ? { icon: { path: glyph.restPath, highlight: glyph.highlight } } : {}),
        };
      },
    );
    const order = loadSessionOrder(cwd, true);
    const displayName = projectDisplayName(cwd, labels);
    const explicitColor = resolveExplicitTabGroupColor(projectKey(cwd), colors, customColors);
    const monogram = monogramFor(displayName);
    projects.push({
      cwd,
      name: displayName,
      appearance: {
        color: explicitColor ?? monogram.fill,
        monogram: {
          code: monogram.code,
          shapePath: monogram.shapePath,
          fill: monogram.fill,
          ink: monogram.ink,
          fontSize: monogram.fontSize,
          letterSpacing: monogram.letterSpacing,
        },
      },
      ...(assigned && groupIds.has(assigned) ? { groupId: assigned } : {}),
      ...(folders.length || order.loose?.length || order.pinned?.length
        ? { sessionLayout: { folders, order } }
        : {}),
      ...(!assigned && pinned.has(key) ? { pinned: true } : {}),
    });
  }
  return {
    version: 1,
    projects,
    groups: railGroups(groups, projects, input.assignments).map(({ group, ...place }) => {
      const explicitColor = projectGroupExplicitColor(group);
      const monogram = monogramFor(group.name);
      const color = explicitColor ?? monogram.fill;
      return {
        id: group.id,
        name: group.name,
        color,
        collapsed: group.collapsed,
        appearance: {
          color,
          monogram: {
            code: monogram.code,
            shapePath: monogram.shapePath,
            fill: monogram.fill,
            ink: monogram.ink,
            fontSize: monogram.fontSize,
            letterSpacing: monogram.letterSpacing,
          },
        },
        ...place,
      };
    }),
    excludedPaths: [...input.lock.lockedProjectKeys],
    excludedGroupIds: [...input.lock.lockedGroupIds],
    ...(input.lock.lockedGroupIds.size ? { concealed: concealedGroups(input) } : {}),
  };
}

/**
 * The rail's order: each top-level group, then the workspaces nested in it with their slot
 * among its projects. Parents are looked up in `groups` only, so one left out of it (locked
 * or hidden) is never named and its workspaces read as top-level groups.
 */
function railGroups(
  groups: readonly ProjectGroup[],
  projects: DesktopProjectDirectory["projects"],
  assignments: Record<string, string>,
): { group: ProjectGroup; parentId?: string; memberIndex?: number }[] {
  const parents = new Map(
    groups.map((group) => [group.id, projectGroupParentId(group, groups, assignments)]),
  );
  return groups
    .filter((group) => !parents.get(group.id))
    .flatMap((parent) => {
      const nested = new Map(
        groups
          .filter((group) => parents.get(group.id) === parent.id)
          .map((group) => [group.id, group]),
      );
      let memberIndex = 0;
      const members = orderProjectGroupMembers(
        projects.filter((project) => project.groupId === parent.id).map((project) => project.cwd),
        [...nested.keys()],
        parent.memberOrder,
        projectIdForPath,
      ).flatMap((member) => {
        const group = member.kind === "group" ? nested.get(member.id) : undefined;
        if (group) return [{ group, parentId: parent.id, memberIndex }];
        memberIndex += 1;
        return [];
      });
      return [{ group: parent }, ...members];
    });
}

/**
 * Password-locked and hidden groups, for the local Host only: it shows a phone a
 * locked group's name, or its projects once that phone holds a grant, and the
 * hidden names after the hidden-list password. Nothing here unlocks the desktop.
 */
function concealedGroups(
  input: Parameters<typeof projectMobileDirectory>[0],
): DesktopConcealedGroups {
  const hiddenIds = input.hiddenGroupIds ?? new Set<string>();
  const { lockedGroupIds: concealedIds } = computeLockSnapshot({
    groups: input.groups,
    assignments: input.assignments,
    hasPassword: false,
    unlocked: new Set(),
    hiddenGroupIds: hiddenIds,
  });
  const byId = new Map(input.groups.map((group) => [group.id, group]));
  const parentOf = (group: ProjectGroup): string | undefined =>
    projectGroupParentId(group, input.groups, input.assignments);

  const lockedIds = new Set(
    input.groups
      .filter((group) => input.lock.lockedGroupIds.has(group.id) && !concealedIds.has(group.id))
      .map((group) => group.id),
  );
  // A project can have several protectors: the group it is filed in and each workspace it is the
  // root of. A grant for one group must not show a project that an unrelated one still protects;
  // a group's own parent is the exception, because it already hides that group.
  const onlyProtectedBy = (cwd: string, groupId: string): boolean => {
    const key = pathKey(cwd);
    const parentId = parentOf(byId.get(groupId)!);
    return input.groups.every((group) => {
      if (group.id === groupId || group.id === parentId) return true;
      if (!input.lock.lockedGroupIds.has(group.id)) return true;
      const root = projectGroupWorkspaceRoot(group);
      return (
        input.assignments[key] !== group.id &&
        !(root && pathKey(root) === key) &&
        !Object.values(group.elsewhere ?? {}).some((known) =>
          [...known.roots, ...known.members].includes(key),
        )
      );
    });
  };
  // A second build with nothing locked yields the rows the phone gets for an open group.
  const open = projectMobileDirectory({
    ...input,
    lock: NOTHING_LOCKED,
    hiddenGroupIds: undefined,
  });
  return {
    locked: open.groups
      .filter((group) => lockedIds.has(group.id))
      .map((group) => ({
        ...group,
        projects: open.projects.filter(
          (project) => project.groupId === group.id && onlyProtectedBy(project.cwd, group.id),
        ),
      })),
    order: open.groups.filter(({ id }) => !concealedIds.has(id)).map(({ id }) => id),
    hidden: input.groups
      .filter((group) => hiddenIds.has(group.id) && input.lock.lockedGroupIds.has(group.id))
      .map((group) => ({ id: group.id, name: group.name, color: projectGroupColor(group) })),
  };
}

const lockViewIds = new WeakMap<object, number>();
let nextLockViewId = 0;
let lastBuild: { inputs: string; directory: DesktopProjectDirectory } | undefined;

/** A cheap fingerprint of everything the build reads. While storage writes can be
 * observed it holds the write counter, not the stored strings, so an unchanged tick
 * never touches storage; otherwise it falls back to the raw stored strings. */
function directoryInputs(currentPaths: readonly string[], view: object): string {
  let viewId = lockViewIds.get(view);
  if (viewId === undefined) lockViewIds.set(view, (viewId = ++nextLockViewId));
  const generation = directoryStorageGeneration();
  if (generation !== undefined)
    return `g${generation}\u0000${viewId}\u0000${currentPaths.join("\u0000")}`;
  const parts = [String(viewId), currentPaths.join("\u0000")];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && DIRECTORY_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix)))
        parts.push(key, localStorage.getItem(key) ?? "");
    }
  } catch {
    return `${++nextLockViewId}`; // Unreadable storage: always rebuild.
  }
  return parts.join("");
}

/** Returns the same object while its stored inputs and paths are unchanged, so the
 * desktop heartbeat can skip rebuilding and re-serializing it. */
export function buildMobileProjectDirectory(
  currentPaths: readonly string[] = [],
): DesktopProjectDirectory {
  const view = getGroupLockView();
  const inputs = directoryInputs(currentPaths, view);
  if (lastBuild?.inputs === inputs) return lastBuild.directory;
  const archived = new Set(loadArchivedProjects().map((project) => pathKey(project.path)));
  const rail = projectRailItems(loadRecents(), "").map((project) => project.path);
  const directory = projectMobileDirectory({
    paths: [...rail, ...currentPaths].filter((path) => !archived.has(pathKey(path))),
    groups: view.groups,
    assignments: loadProjectGroupAssignments(view.groups),
    lock: view.lock,
    hiddenGroupIds: view.hiddenGroupIds,
    pinned: loadPinnedProjects(),
  });
  const result = {
    ...directory,
    projects: directory.projects.filter((project) => !archived.has(pathKey(project.cwd))),
    excludedPaths: [...new Set([...directory.excludedPaths, ...archived])],
    // Without it the Host counts every excluded project as hidden.
    ...(concealmentKnown()
      ? { archivedPaths: [...archived].filter((key) => !view.lock.lockedProjectKeys.has(key)) }
      : {}),
  };
  lastBuild = { inputs, directory: result };
  return result;
}
