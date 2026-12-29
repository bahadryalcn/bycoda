import type { LockSnapshot } from "../../group-lock/public/lockState";
import { withRoomPrivacyMutation } from "../../group-lock/public/roomPrivacy";
import { t, type t as translator } from "../../../shared/i18n";
import {
  normalizeLegacyExtendedPathKey,
  parentPath,
  pathKey,
  rebasePath,
  slash,
} from "../../../shared/lib/paths";
import { moveIdByStep, orderByIds, type MoveStep } from "../../../shared/lib/reorder";
import { normalizeProjectMascotName } from "./projectMascots";
import { TAB_GROUP_COLORS, tabGroupColor } from "../../workspace/model/tabGroups";
import { useSyncExternalStore } from "react";
import type { ModelRoutingScope } from "../../../shared/model/host-contracts/model-routing";
import {
  notifyProjectPathsChanged,
  subscribeProjectPathsChanged,
  type RecentProject,
} from "./recents";

const GROUPS_KEY = "bycoda.projectGroups";
const ASSIGNMENTS_KEY = "bycoda.projectGroupAssignments";
const FILING_STATE_KEY = "bycoda.projectFilingState";
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type ProjectGroup = {
  id: string;
  name: string;
  collapsed: boolean;
  colorIndex?: number;
  customColor?: string;
  mascot?: string;
  /** Personal or work scope for model routing; its projects inherit it unless tagged themselves. */
  kind?: ModelRoutingScope;
  /** The `.code-workspace` file this group mirrors, when it was created from one. */
  workspaceFile?: string;
  /**
   * The folders that file listed at the last sync. A folder the file no longer
   * lists stays filed; only the owner moves it out.
   */
  workspaceFolders?: string[];
  /** Synced workspace header and its resolved rail location on this desktop. */
  syncedWorkspace?: {
    rootProjectId: string;
    includesRoot: boolean;
    sourceMachineId?: string;
    path?: string;
    parentId?: string;
  } | null;
  /**
   * What sync knows about this group beyond its own link and filings, by machine. It never moves
   * anything in the rail; it only keeps these projects as protected as the group.
   */
  elsewhere?: Record<string, KnownElsewhere>;
  /** Opening the group asks for the app lock password. See group-lock. */
  lockable?: boolean;
  /**
   * Where nested workspaces sit among the group's projects, as member keys or
   * synced project ids. Projects keep the rail order among themselves.
   */
  memberOrder?: string[];
};

export type KnownElsewhere = {
  /** Path keys of the workspace's roots on every computer, under every name of the folder. */
  roots: string[];
  /** Path keys of projects that are filed here under another name of their folder. */
  members: string[];
  /** The groups that one of those roots is filed in. */
  parents: string[];
};

export type ProjectGroupMember = { kind: "project" | "group"; id: string };

/** The key a member is saved under in `ProjectGroup.memberOrder`. */
export function memberKey(member: ProjectGroupMember): string {
  return member.kind === "group" ? `group:${member.id}` : pathKey(member.id);
}

/**
 * Interleaves a group's projects and nested workspaces. The saved order fixes which slots hold a
 * workspace; projects fill the other slots in their own order, so moving projects elsewhere (rail
 * order, bulk moves) still applies. Members the saved order does not know follow, projects first.
 */
export function orderProjectGroupMembers(
  projectPaths: readonly string[],
  groupIds: readonly string[],
  memberOrder: readonly string[] = [],
  projectIdForPath?: (path: string) => string | undefined,
): ProjectGroupMember[] {
  const projects: ProjectGroupMember[] = projectPaths.map((id) => ({
    kind: "project",
    id,
  }));
  const groups: ProjectGroupMember[] = groupIds.map((id) => ({
    kind: "group",
    id,
  }));
  const byKey = new Map([...projects, ...groups].map((member) => [memberKey(member), member]));
  if (projectIdForPath && memberOrder.length > 0) {
    for (const project of projects) {
      const projectId = projectIdForPath(project.id);
      if (projectId) byKey.set(projectId, project);
    }
  }
  const seen = new Set<ProjectGroupMember>();
  const known = memberOrder.flatMap((key) => {
    const member = byKey.get(key);
    if (!member || seen.has(member)) return [];
    seen.add(member);
    return [member];
  });
  const knownGroups = known.filter((member) => member.kind === "group");
  const placedGroups = new Set(knownGroups.map((member) => member.id));
  const nextProject = projects[Symbol.iterator]();
  const ordered = known.map((member) =>
    member.kind === "group" ? member : (nextProject.next().value as ProjectGroupMember),
  );
  return [...ordered, ...nextProject, ...groups.filter((member) => !placedGroups.has(member.id))];
}

/** Saves the interleaved order of a group's projects and nested workspaces. */
export function saveProjectGroupMemberOrder(
  id: string,
  members: readonly ProjectGroupMember[],
): Promise<boolean> {
  return withRoomPrivacyMutation(() =>
    updateProjectGroup(id, (group) => ({ ...group, memberOrder: members.map(memberKey) })),
  );
}

/** A linked workspace opens the directory containing its workspace file as a project. */
export function projectGroupWorkspaceRoot(group: ProjectGroup): string | null {
  return group.workspaceFile
    ? parentPath(slash(group.workspaceFile))
    : (group.syncedWorkspace?.path ?? null);
}

export function isWorkspaceProjectGroup(group: ProjectGroup): boolean {
  return !!(group.workspaceFile || group.syncedWorkspace);
}

export function projectGroupIncludesWorkspaceRoot(group: ProjectGroup): boolean {
  if (!group.workspaceFile) return group.syncedWorkspace?.includesRoot === true;
  const root = projectGroupWorkspaceRoot(group);
  if (!root) return false;
  const key = pathKey(root);
  return group.workspaceFolders?.some((path) => pathKey(path) === key) ?? false;
}

/** Roots represented by workspace headers rather than standalone rail rows. */
export function projectGroupWorkspaceRootKeys(groups: readonly ProjectGroup[]): Set<string> {
  return new Set(
    groups.flatMap((group) => {
      const root = projectGroupWorkspaceRoot(group);
      return root ? [pathKey(root)] : [];
    }),
  );
}

/** Declared roots stay child rows even when assignments track workspace parents. */
export function addListedWorkspaceRoots(
  groups: readonly ProjectGroup[],
  sections: { pinned: RecentProject[]; projects: RecentProject[] },
  byGroup: Map<string, RecentProject[]>,
  visible: (project: RecentProject, groupId: string) => boolean,
): void {
  const projects = [...sections.pinned, ...sections.projects];
  for (const group of groups) {
    const root = projectGroupWorkspaceRoot(group);
    if (!root || !projectGroupIncludesWorkspaceRoot(group)) continue;
    const project = projects.find((item) => pathKey(item.path) === pathKey(root)) ?? {
      path: root,
      openedAt: 0,
    };
    if (project && visible(project, group.id)) byGroup.get(group.id)?.unshift(project);
  }
}

/** A workspace can sit inside an ordinary group without changing its linked folders. */
export function projectGroupParentId(
  group: ProjectGroup,
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): string | undefined {
  const root = projectGroupWorkspaceRoot(group);
  const id = root ? projectGroupIdForPath(root, assignments) : group.syncedWorkspace?.parentId;
  return groups.some(
    (parent) => parent.id === id && parent.id !== group.id && !isWorkspaceProjectGroup(parent),
  )
    ? id
    : undefined;
}

/**
 * Groups that must be open to show `path`: the group it is assigned to, then each
 * ancestor. A linked workspace root is its own header, so only its parents count.
 * Nearest first; callers skip locked groups.
 */
export function projectGroupIdsToExpand(
  path: string,
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): string[] {
  return groupChainFrom(projectGroupIdForPath(path, assignments), groups, assignments);
}

/** The groups a group sits in, nearest first, without the group itself. */
export function projectGroupAncestorIds(
  groupId: string,
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): string[] {
  const group = groups.find((entry) => entry.id === groupId);
  const parentId = group ? projectGroupParentId(group, groups, assignments) : undefined;
  return groupChainFrom(parentId, groups, assignments).filter((id) => id !== groupId);
}

/**
 * The group a project belongs to: the workspace it is the root of, else the one it is filed in.
 * When several workspaces share the root, only where it is filed decides, never the group order.
 */
export function projectOwnerGroupId(
  path: string,
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): string | undefined {
  const key = pathKey(path);
  const workspaces = groups.filter((group) => {
    const root = projectGroupWorkspaceRoot(group);
    return root != null && pathKey(root) === key;
  });
  return workspaces.length === 1 ? workspaces[0]!.id : projectGroupIdForPath(path, assignments);
}

/**
 * Every group a project belongs to, nearest first. Unlike `projectGroupIdsToExpand`, which opens
 * rail sections, a workspace here also owns its root.
 */
export function projectGroupChain(
  path: string,
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): string[] {
  return groupChainFrom(projectOwnerGroupId(path, groups, assignments), groups, assignments);
}

type ProjectGroupEntry = { group: ProjectGroup; workspace: boolean; parent?: ProjectGroup };

export type ProjectGroupNode = Omit<ProjectGroupEntry, "parent"> & {
  /** The name to show in a flat list: a workspace in a group reads "Group / workspace". */
  label: string;
};

/** What a flat list calls the entry. Components pass the `t` of `useT()`. */
export const projectGroupLabel = (
  { group, parent }: ProjectGroupEntry,
  translate: typeof translator,
): string => (parent ? translate("{p0} / {p1}", { p0: parent.name, p1: group.name }) : group.name);

/**
 * The one flat order for every list of groups: each group, then the workspaces in it. A parent
 * the caller left out (hidden or locked) is never named.
 */
export function projectGroupEntries(
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): ProjectGroupEntry[] {
  const parents = new Map(
    groups.map((group) => [group.id, projectGroupParentId(group, groups, assignments)]),
  );
  const node = (group: ProjectGroup, parent?: ProjectGroup): ProjectGroupEntry => ({
    group,
    workspace: isWorkspaceProjectGroup(group),
    parent,
  });
  return groups
    .filter((group) => !parents.get(group.id))
    .flatMap((parent) => [
      node(parent),
      ...groups
        .filter((group) => parents.get(group.id) === parent.id)
        .map((group) => node(group, parent)),
    ]);
}

/** Resolve a batch of project paths against one snapshot of the rail.
 * Shared workspace roots follow explicit filing, just like projectOwnerGroupId. */
export function projectGroupLookup(
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
) {
  const byId = new Map<string, ProjectGroupEntry>();
  const roots = new Map<string, ProjectGroupEntry | null>();
  for (const entry of projectGroupEntries(groups, assignments)) {
    byId.set(entry.group.id, entry);
    const root = projectGroupWorkspaceRoot(entry.group);
    if (root == null) continue;
    const key = pathKey(root);
    roots.set(key, roots.has(key) ? null : entry);
  }
  return (path: string) => {
    const key = pathKey(path);
    return roots.get(key) ?? byId.get(assignments[key]);
  };
}

/** The entries with their names in the current language. */
export function projectGroupTree(
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): ProjectGroupNode[] {
  return projectGroupEntries(groups, assignments).map((entry) => ({
    group: entry.group,
    workspace: entry.workspace,
    label: projectGroupLabel(entry, t),
  }));
}

function groupChainFrom(
  start: string | undefined,
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
): string[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const ids: string[] = [];
  let current = start ? byId.get(start) : undefined;
  while (current && !ids.includes(current.id)) {
    ids.push(current.id);
    const parentId = projectGroupParentId(current, groups, assignments);
    current = parentId ? byId.get(parentId) : undefined;
  }
  return ids;
}

/** What this build keeps of a stored or received group; `null` when it is not one. */
export function normalizeProjectGroup(value: unknown): ProjectGroup | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<ProjectGroup>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.name !== "string" || !candidate.name.trim()) return null;

  const colorIndex =
    typeof candidate.colorIndex === "number" &&
    Number.isInteger(candidate.colorIndex) &&
    candidate.colorIndex >= 0 &&
    candidate.colorIndex < TAB_GROUP_COLORS.length
      ? candidate.colorIndex
      : undefined;
  const customColor =
    typeof candidate.customColor === "string" && HEX_COLOR_RE.test(candidate.customColor)
      ? candidate.customColor.toLowerCase()
      : undefined;
  const mascot =
    typeof candidate.mascot === "string"
      ? (normalizeProjectMascotName(candidate.mascot) ?? undefined)
      : undefined;

  const workspaceFile =
    typeof candidate.workspaceFile === "string" && candidate.workspaceFile.trim()
      ? slash(candidate.workspaceFile.trim())
      : undefined;
  const workspaceFolders =
    workspaceFile && Array.isArray(candidate.workspaceFolders)
      ? uniquePaths(candidate.workspaceFolders)
      : [];
  const syncedWorkspace = candidate.syncedWorkspace;

  return {
    id: candidate.id,
    name: candidate.name.trim(),
    collapsed: candidate.collapsed === true,
    ...(customColor ? { customColor } : colorIndex == null ? {} : { colorIndex }),
    ...(mascot ? { mascot } : {}),
    ...(candidate.kind === "personal" || candidate.kind === "work" ? { kind: candidate.kind } : {}),
    ...(workspaceFile ? { workspaceFile, workspaceFolders } : {}),
    ...(syncedWorkspace === null
      ? { syncedWorkspace: null }
      : typeof syncedWorkspace?.rootProjectId === "string" &&
          syncedWorkspace.rootProjectId &&
          typeof syncedWorkspace.includesRoot === "boolean"
        ? {
            syncedWorkspace: {
              rootProjectId: syncedWorkspace.rootProjectId,
              includesRoot: syncedWorkspace.includesRoot,
              ...(typeof syncedWorkspace.sourceMachineId === "string" &&
              syncedWorkspace.sourceMachineId
                ? { sourceMachineId: syncedWorkspace.sourceMachineId }
                : {}),
              ...(typeof syncedWorkspace.path === "string" && syncedWorkspace.path
                ? { path: syncedWorkspace.path }
                : {}),
              ...(typeof syncedWorkspace.parentId === "string" && syncedWorkspace.parentId
                ? { parentId: syncedWorkspace.parentId }
                : {}),
            },
          }
        : {}),
    ...(candidate.lockable === true ? { lockable: true } : {}),
    ...(Array.isArray(candidate.memberOrder)
      ? {
          memberOrder: [
            ...new Set(
              candidate.memberOrder
                .filter((key) => typeof key === "string" && key)
                .map(normalizeLegacyExtendedPathKey),
            ),
          ],
        }
      : {}),
    ...normalizeElsewhere(candidate.elsewhere),
  };
}

function normalizeElsewhere(value: unknown): Pick<ProjectGroup, "elsewhere"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const texts = (list: unknown) =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  const pathKeys = (list: unknown) => [...new Set(texts(list).map(pathKey))];
  const known = Object.entries(value as Record<string, Partial<KnownElsewhere> | null>).map(
    ([machineId, entry]) => [
      machineId,
      {
        roots: pathKeys(entry?.roots),
        members: pathKeys(entry?.members),
        parents: texts(entry?.parents),
      },
    ],
  );
  return known.length > 0 ? { elsewhere: Object.fromEntries(known) } : {};
}

function uniquePaths(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const path = slash(value.trim());
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

/** False when the stored groups exist but cannot be read: unknown is not "no groups". */
export function projectGroupsReadable(): boolean {
  try {
    const raw = localStorage.getItem(GROUPS_KEY);
    return raw === null || Array.isArray(JSON.parse(raw));
  } catch {
    return false;
  }
}

export function loadProjectGroups(): ProjectGroup[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(GROUPS_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const groups: ProjectGroup[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      const group = normalizeProjectGroup(value);
      if (!group || seen.has(group.id)) continue;
      seen.add(group.id);
      groups.push(group);
    }
    return groups;
  } catch {
    return [];
  }
}

export function saveProjectGroups(groups: ProjectGroup[]): boolean {
  const normalized = groups.flatMap((group) => {
    const value = normalizeProjectGroup(group);
    return value ? [value] : [];
  });
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(normalized));
    notifyProjectPathsChanged();
    return true;
  } catch {
    return false;
  }
}

export function loadProjectGroupAssignments(
  groups: readonly ProjectGroup[] = loadProjectGroups(),
): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ASSIGNMENTS_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const groupIds = new Set(groups.map((group) => group.id));
    const out: Record<string, string> = {};
    for (const [rawKey, groupId] of Object.entries(parsed)) {
      if (!rawKey || typeof groupId !== "string" || !groupIds.has(groupId)) continue;
      const key = pathKey(rawKey);
      if (!(key in out) || rawKey === key) out[key] = groupId;
    }
    return out;
  } catch {
    return {};
  }
}

let assignmentsCache: { key: string; assignments: Record<string, string> } | null = null;

/** The assignments, with one object identity while the stored groups and assignments are unchanged. */
function projectGroupAssignmentsSnapshot(): Record<string, string> {
  let key = "";
  try {
    key = `${localStorage.getItem(GROUPS_KEY)}
${localStorage.getItem(ASSIGNMENTS_KEY)}`;
  } catch {
    /* storage unavailable: nothing saved */
  }
  if (assignmentsCache?.key !== key)
    assignmentsCache = { key, assignments: loadProjectGroupAssignments() };
  return assignmentsCache.assignments;
}

const NO_ASSIGNMENTS: Record<string, string> = {};

function subscribeProjectGroupAssignments(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const stop = subscribeProjectPathsChanged(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    stop();
    window.removeEventListener("storage", onChange);
  };
}

/** `loadProjectGroupAssignments` for render: re-renders the caller when groups or assignments are saved. */
export function useProjectGroupAssignments(): Record<string, string> {
  return useSyncExternalStore(
    subscribeProjectGroupAssignments,
    projectGroupAssignmentsSnapshot,
    () => NO_ASSIGNMENTS,
  );
}

/** What this computer alone knows about its filings, by path key. */
type FilingState = {
  /** Filings (path key to group id) that the owner did not make here. Every other one is theirs. */
  automatic: Record<string, string>;
  /** The number of the owner's last choice for a path, also when they chose no group. */
  choices: Record<string, number>;
  lastChoice: number;
};

/**
 * Saves the whole map. `chosen` names the paths the owner just filed or unfiled: picking the
 * group an import already used makes that filing the owner's. The choice is saved first, so a
 * failed save never leaves an owner's filing marked automatic. Any other filing that changes
 * stops being automatic on its own.
 */
export function saveProjectGroupAssignments(
  assignments: Record<string, string>,
  chosen: readonly string[] = [],
): boolean {
  // Unreadable state stops sync, but never the owner: a move into a protected group must work.
  const state = loadFilingState();
  let next = state;
  if (state && chosen.length > 0) {
    const automatic = { ...state.automatic };
    const choices = { ...state.choices };
    const lastChoice = state.lastChoice + 1;
    for (const key of chosen.map(pathKey)) {
      delete automatic[key];
      choices[key] = lastChoice;
    }
    next = { automatic, choices, lastChoice };
    if (!saveFilingState(next)) return false;
  }
  try {
    localStorage.setItem(ASSIGNMENTS_KEY, JSON.stringify(assignments));
  } catch {
    if (state && next !== state) saveFilingState(state);
    return false;
  }
  if (next) {
    const marks = Object.entries(next.automatic);
    const kept = marks.filter(([key, groupId]) => assignments[key] === groupId);
    // Only frees storage: a mark counts only while its group matches the filing.
    if (kept.length < marks.length)
      saveFilingState({ ...next, automatic: Object.fromEntries(kept) });
  }
  notifyProjectPathsChanged();
  return true;
}

function isRecordOf(value: unknown, type: "string" | "number"): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === type)
  );
}

function normalizeFilingRecord<T>(
  record: Record<string, T>,
  pick: (existing: T, incoming: T, rawKey: string, key: string) => T,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [rawKey, value] of Object.entries(record)) {
    const key = pathKey(rawKey);
    out[key] = key in out ? pick(out[key]!, value, rawKey, key) : value;
  }
  return out;
}

/** Null when the saved state cannot be read. Nothing saved yet is not an error. */
function loadFilingState(): FilingState | null {
  try {
    const raw = localStorage.getItem(FILING_STATE_KEY);
    if (raw === null) return { automatic: {}, choices: {}, lastChoice: 0 };
    const state = JSON.parse(raw) as FilingState | null;
    if (
      !isRecordOf(state?.automatic, "string") ||
      !isRecordOf(state?.choices, "number") ||
      !Number.isSafeInteger(state?.lastChoice)
    )
      return null;
    return {
      automatic: normalizeFilingRecord(state!.automatic, (existing, incoming, rawKey, key) =>
        rawKey === key ? incoming : existing,
      ),
      choices: normalizeFilingRecord(state!.choices, (existing, incoming) =>
        Math.max(existing, incoming),
      ),
      lastChoice: state!.lastChoice,
    };
  } catch {
    return null;
  }
}

function saveFilingState(state: FilingState): boolean {
  try {
    localStorage.setItem(FILING_STATE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/** For sync, which must stop rather than read an unknown filing as the owner's. */
function requireFilingState(): FilingState {
  const state = loadFilingState();
  if (!state)
    throw new Error("Library sync stopped because saved group details could not be read.");
  return state;
}

/**
 * Remembers filings that the owner did not make here. Sync never sends one over another
 * computer's filing. Call it before saving the assignments, so a failed save never makes one look
 * like the owner's.
 */
function markAutomaticFilings(filings: Record<string, string>): boolean {
  const state = loadFilingState();
  return !!state && saveFilingState({ ...state, automatic: { ...state.automatic, ...filings } });
}

/** The path keys in `assignments` whose filing is still automatic. Throws on unreadable state. */
export function automaticFilingKeys(assignments: Record<string, string>): Set<string> {
  return new Set(
    Object.entries(requireFilingState().automatic).flatMap(([key, groupId]) =>
      assignments[key] === groupId ? [key] : [],
    ),
  );
}

/** Each path key's last owner choice; a changed number is a newer one. Throws on unreadable state. */
export function ownerFilingChoices(): Readonly<Record<string, number>> {
  return requireFilingState().choices;
}

/**
 * Keeps a filing automatic, or the owner's, when its project's path changes. Call it before
 * saving the move, and do not save the move when this is false.
 */
export function carryFilingState(oldKey: string, newKey: string): boolean {
  const state = loadFilingState();
  if (!state) return false;
  const { [newKey]: _mark, ...automatic } = state.automatic;
  const { [newKey]: _choice, ...choices } = state.choices;
  const groupId = state.automatic[oldKey];
  if (groupId && loadProjectGroupAssignments()[oldKey] === groupId) automatic[newKey] = groupId;
  if (oldKey in state.choices) choices[newKey] = state.choices[oldKey];
  if (automatic[newKey] === state.automatic[newKey] && choices[newKey] === state.choices[newKey])
    return true;
  return saveFilingState({ ...state, automatic, choices });
}

/**
 * Makes a filing that outlives its project's data automatic, so it never replaces a later move
 * on another computer. Throws when that cannot be saved. Returns an undo.
 */
export function releaseProjectFiling(path: string): () => void {
  const key = pathKey(path);
  const groupId = loadProjectGroupAssignments()[key];
  const state = loadFilingState();
  if (!groupId || state?.automatic[key] === groupId) return () => {};
  if (!state || !markAutomaticFilings({ [key]: groupId }))
    throw new Error(t("Could not save project group assignment."));
  return () => void saveFilingState(state);
}

export function projectGroupIdForPath(
  path: string,
  assignments: Record<string, string>,
): string | undefined {
  return assignments[pathKey(path)];
}

export function setProjectGroupAssignment(
  path: string,
  groupId: string | null,
): Record<string, string> {
  const next = loadProjectGroupAssignments();
  const key = pathKey(path);
  if (groupId == null) delete next[key];
  else if (loadProjectGroups().some((group) => group.id === groupId)) {
    next[key] = groupId;
  }
  if (!saveProjectGroupAssignments(next, [path]))
    throw new Error(t("Could not save project group assignment."));
  return next;
}

/**
 * Unfiles a project whose data was removed, which is not a choice to send to other computers. A
 * workspace root stays filed: its filing decides where the whole workspace sits, and so the tag
 * and lock that the workspace's other projects inherit.
 */
export function removeProjectGroupAssignment(path: string): void {
  const key = pathKey(path);
  if (projectGroupWorkspaceRootKeys(loadProjectGroups()).has(key)) return;
  const { [key]: filed, ...next } = loadProjectGroupAssignments();
  if (filed && !saveProjectGroupAssignments(next))
    throw new Error(t("Could not save project group assignment."));
}

/** The group with its workspace root moved from `from` to `to`, or the same group. */
function moveWorkspaceRoot(
  group: ProjectGroup,
  from: string,
  to: string,
  rootProjectId: string | undefined,
): ProjectGroup {
  const root = projectGroupWorkspaceRoot(group);
  if (!root || pathKey(root) !== pathKey(from)) return group;
  const { workspaceFile, workspaceFolders = [], syncedWorkspace } = group;
  return {
    ...group,
    ...(workspaceFile
      ? {
          workspaceFile: rebasePath(workspaceFile, from, to),
          workspaceFolders: workspaceFolders.map((path) => rebasePath(path, from, to)),
        }
      : {}),
    ...(syncedWorkspace?.path && pathKey(syncedWorkspace.path) === pathKey(from)
      ? {
          syncedWorkspace: {
            ...syncedWorkspace,
            path: to,
            ...(rootProjectId && { rootProjectId }),
          },
        }
      : {}),
  };
}

/**
 * Follows a renamed project folder. A workspace whose root moved is saved first: its members
 * inherit the lock and tag of the group its root is filed in. `rootProjectId` is the new path's
 * sync id.
 */
export function rebaseProjectGroupAssignment(
  from: string,
  to: string,
  rootProjectId?: string,
): void {
  const oldKey = pathKey(from);
  const newKey = pathKey(to);
  if (oldKey === newKey) return;
  const groups = loadProjectGroups();
  const movedGroups = groups.map((group) => moveWorkspaceRoot(group, from, to, rootProjectId));
  const workspaces = groups.filter((group, index) => group !== movedGroups[index]);
  const before = loadProjectGroupAssignments(groups);
  const next = { ...before };
  const moves: [string, string][] = [];
  if (workspaces.length > 0) {
    // A leftover filing at the new path must not move the workspace.
    delete next[newKey];
    // Listed folders move on disk too. Their old filing stays until their own path is updated.
    for (const path of workspaces.flatMap((group) => group.workspaceFolders ?? [])) {
      const key = pathKey(path);
      const movedKey = pathKey(rebasePath(path, from, to));
      if (key !== oldKey && key !== movedKey && next[key] && !next[movedKey]) {
        moves.push([key, movedKey]);
        next[movedKey] = next[key];
      }
    }
  }
  if (before[oldKey] && !next[newKey]) {
    moves.push([oldKey, newKey]);
    next[newKey] = before[oldKey];
  }
  delete next[oldKey];
  const filingsChanged = moves.length > 0 || oldKey in before || before[newKey] !== next[newKey];
  if (workspaces.length === 0 && !filingsChanged) return;
  if (workspaces.length > 0 && !saveProjectGroups(movedGroups))
    throw new Error(t("Could not save project group assignment."));
  if (
    filingsChanged &&
    !(
      moves.every(([key, movedKey]) => carryFilingState(key, movedKey)) &&
      saveProjectGroupAssignments(next)
    )
  ) {
    // With the new root but the old filing, the workspace would leave its group.
    if (workspaces.length > 0) saveProjectGroups(groups);
    throw new Error(t("Could not save project group assignment."));
  }
}

/** False when the group does not exist or the change could not be saved. */
export function updateProjectGroup(
  id: string,
  update: (group: ProjectGroup) => ProjectGroup,
): boolean {
  const current = loadProjectGroups();
  if (!current.some((group) => group.id === id)) return false;
  return saveProjectGroups(current.map((group) => (group.id === id ? update(group) : group)));
}

/**
 * Saves the groups in this order. A group the list leaves out keeps its place
 * after the others, so a stale drag from another window never drops one.
 */
export function reorderProjectGroups(ids: readonly string[]): boolean {
  const current = loadProjectGroups();
  const next = orderByIds(current, [...ids]);
  if (next.every((group, index) => group.id === current[index].id)) return true;
  return saveProjectGroups(next);
}

/** Moves one group a step up or down the list, or to the top. */
export function moveProjectGroup(id: string, step: MoveStep): boolean {
  const current = loadProjectGroups();
  const ids = current.map((group) => group.id);
  const next = moveIdByStep(ids, id, step);
  return next === ids ? false : reorderProjectGroups(next);
}

/** Removes the group; its projects become ungrouped. */
export function deleteProjectGroup(id: string): boolean {
  const nextGroups = loadProjectGroups().filter((group) => group.id !== id);
  if (!saveProjectGroups(nextGroups)) return false;
  return saveProjectGroupAssignments(loadProjectGroupAssignments(nextGroups));
}

export function projectGroupExplicitColor(group: ProjectGroup): string | undefined {
  if (group.customColor) return group.customColor;
  if (
    group.colorIndex != null &&
    group.colorIndex >= 0 &&
    group.colorIndex < TAB_GROUP_COLORS.length
  ) {
    return TAB_GROUP_COLORS[group.colorIndex];
  }
  return undefined;
}

export function projectGroupColor(group: ProjectGroup): string {
  return projectGroupExplicitColor(group) ?? tabGroupColor(group.id);
}

export function nextProjectGroupName(groups: ProjectGroup[]): string {
  const names = new Set(groups.map((group) => group.name.toLocaleLowerCase()));
  if (!names.has("new group")) return "New group";
  for (let suffix = 2; ; suffix += 1) {
    const name = `New group ${suffix}`;
    if (!names.has(name.toLocaleLowerCase())) return name;
  }
}

export function createProjectGroup(groups: ProjectGroup[]): ProjectGroup {
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  return {
    id,
    name: nextProjectGroupName(groups),
    collapsed: false,
  };
}

function sameGroupName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

/** Whether a group may be picked by its name: never a workspace, nor a locked or hidden group. */
export function isNamedGroupTarget(
  group: ProjectGroup,
  lockedGroupIds: LockSnapshot["lockedGroupIds"],
): boolean {
  return !isWorkspaceProjectGroup(group) && !lockedGroupIds.has(group.id);
}

/** `existing`, or a new group with this name. */
function ensureGroup(existing: ProjectGroup | undefined, name: string): ProjectGroup | null {
  if (existing) return existing;
  const groups = loadProjectGroups();
  const group = { ...createProjectGroup(groups), name: name.trim() };
  return saveProjectGroups([...groups, group]) ? group : null;
}

function findNamedGroup(
  name: string,
  lockedGroupIds: LockSnapshot["lockedGroupIds"],
): ProjectGroup | undefined {
  return loadProjectGroups().find(
    (group) => sameGroupName(group.name, name) && isNamedGroupTarget(group, lockedGroupIds),
  );
}

/**
 * The owner's choice: puts the projects in the open, ordinary group with this name, creating it
 * when there is none. A project already in another group moves.
 */
export function assignProjectsToNamedGroup(
  name: string,
  paths: readonly string[],
  lockedGroupIds: LockSnapshot["lockedGroupIds"],
): ProjectGroup | null {
  if (!name.trim() || paths.length === 0) return null;
  const group = ensureGroup(findNamedGroup(name, lockedGroupIds), name);
  if (!group) return null;
  const assignments = loadProjectGroupAssignments();
  for (const path of paths) assignments[pathKey(path)] = group.id;
  return saveProjectGroupAssignments(assignments, paths) ? group : null;
}

/** Session import's version of `assignProjectsToNamedGroup`: it never moves a filed project. */
export function fileImportedProjects(
  name: string,
  paths: readonly string[],
  lockedGroupIds: LockSnapshot["lockedGroupIds"],
): ProjectGroup | null {
  if (!name.trim() || unfiledProjects(paths).length === 0) return null;
  const group = ensureGroup(findNamedGroup(name, lockedGroupIds), name);
  return group && fileAutomatically(group.id, paths) ? group : null;
}

/**
 * Groups that already stand for this workspace file: those linked to it, else synced workspaces
 * without a local file that match both its folder and its name. One folder can hold several
 * workspace files, so the folder alone does not identify a workspace.
 */
function workspaceImportMatches(
  name: string,
  file: string,
  groups: readonly ProjectGroup[],
): { linked: boolean; matches: ProjectGroup[] } {
  const fileKey = pathKey(slash(file));
  const linked = groups.filter(
    (group) => group.workspaceFile && pathKey(group.workspaceFile) === fileKey,
  );
  if (linked.length) return { linked: true, matches: linked };
  const rootKey = pathKey(parentPath(slash(file)));
  return {
    linked: false,
    matches: groups.filter(
      (group) =>
        !group.workspaceFile &&
        !!group.syncedWorkspace?.path &&
        pathKey(group.syncedWorkspace.path) === rootKey &&
        sameGroupName(group.name, name),
    ),
  };
}

/**
 * The folders an import or a workspace sync may file. One that is already filed stays there, and
 * so does the root of an existing workspace: filing a root moves its whole workspace, and with it
 * the tag (so the accounts) and the lock that the workspace's projects inherit.
 */
export function unfiledProjects(paths: readonly string[]): string[] {
  const groups = loadProjectGroups();
  const assignments = loadProjectGroupAssignments(groups);
  const roots = projectGroupWorkspaceRootKeys(groups);
  return paths.filter(
    (path) => !projectGroupIdForPath(path, assignments) && !roots.has(pathKey(path)),
  );
}

/** Files the paths that `unfiledProjects` allows, as automatic filings. */
export function fileAutomatically(groupId: string, paths: readonly string[]): boolean {
  if (!loadProjectGroups().some((group) => group.id === groupId)) return false;
  const filings = Object.fromEntries(
    unfiledProjects(paths).map((path) => [pathKey(path), groupId]),
  );
  if (Object.keys(filings).length === 0) return true;
  return (
    markAutomaticFilings(filings) &&
    saveProjectGroupAssignments({ ...loadProjectGroupAssignments(), ...filings })
  );
}

/**
 * The workspace's folders that an import may open and rename. A locked or hidden project is left
 * as it is. Empty when the workspace itself is protected, or when its root is: a workspace sits
 * where its root is filed, so importing it would add it to that protected group.
 */
export function importableWorkspaceFolders(
  name: string,
  file: string,
  folders: readonly string[],
  lock: LockSnapshot,
): string[] {
  if (lock.lockedProjectKeys.has(pathKey(parentPath(slash(file))))) return [];
  const { matches } = workspaceImportMatches(name, file, loadProjectGroups());
  if (matches.some((group) => lock.lockedGroupIds.has(group.id))) return [];
  return folders.filter((path) => !lock.lockedProjectKeys.has(pathKey(path)));
}

/**
 * Links a workspace file to the group that certainly mirrors it, else to a new one, and files the
 * folders that are not filed anywhere yet. `folders` is the whole list, so folders filed
 * elsewhere count as already listed.
 */
export function importWorkspaceGroup(
  name: string,
  file: string,
  folders: readonly string[],
  lock: LockSnapshot,
): ProjectGroup | null {
  const paths = importableWorkspaceFolders(name, file, folders, lock);
  if (!name.trim() || paths.length === 0) return null;
  const { linked, matches } = workspaceImportMatches(name, file, loadProjectGroups());
  const group = ensureGroup(linked || matches.length === 1 ? matches[0] : undefined, name);
  if (!group || !fileAutomatically(group.id, paths)) return null;
  return linkProjectGroup(group.id, file, folders) ? group : null;
}

/** Remembers the workspace file a group mirrors and the folders it listed. False when not saved. */
export function linkProjectGroup(
  id: string,
  workspaceFile: string,
  folders: readonly string[],
): boolean {
  return updateProjectGroup(id, (group) => ({
    ...group,
    workspaceFile,
    workspaceFolders: [...folders],
  }));
}

/**
 * Stops mirroring the file. The group and its projects stay as they are. Where another computer
 * links the workspace too, its link is what remains.
 */
export function unlinkProjectGroup(id: string): void {
  updateProjectGroup(id, (group) => {
    const { workspaceFile: _file, workspaceFolders: _folders, ...rest } = group;
    return { ...rest, syncedWorkspace: group.syncedWorkspace ?? null };
  });
}

/** Why the owner's change was not allowed. Its text names nothing and says what to do instead. */
export class ProjectGroupRefusal extends Error {}

/**
 * Moves the projects the owner picked into the group. Changes nothing when the group is gone,
 * when it or one of the projects is locked or hidden, or when a workspace would get a workspace's
 * own folder: no workspace can be a parent, so that root's workspace would leave its group and
 * lose the lock and tag it inherits.
 */
export function changeProjectGroupMembers(
  id: string,
  add: readonly string[],
  lock: LockSnapshot,
): void {
  const groups = loadProjectGroups();
  const target = groups.find((group) => group.id === id);
  if (
    !target ||
    lock.lockedGroupIds.has(id) ||
    add.some((path) => lock.lockedProjectKeys.has(pathKey(path)))
  )
    throw new ProjectGroupRefusal(
      t(
        "The project could not be added to this group. Check your locked and hidden groups, then try again.",
      ),
    );
  const roots = projectGroupWorkspaceRootKeys(groups);
  if (isWorkspaceProjectGroup(target) && add.some((path) => roots.has(pathKey(path))))
    throw new ProjectGroupRefusal(
      t("A workspace's own folder cannot be added to a workspace. Choose another folder."),
    );
  const assignments = loadProjectGroupAssignments();
  for (const path of add) assignments[pathKey(path)] = id;
  if (!saveProjectGroupAssignments(assignments, add))
    throw new Error(t("Could not save project group membership."));
}

/** Paths (as stored keys) currently assigned to the group. */
export function projectGroupMembers(id: string, assignments: Record<string, string>): string[] {
  return Object.keys(assignments).filter((key) => assignments[key] === id);
}
