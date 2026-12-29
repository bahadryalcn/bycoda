import { pathKey } from "../../../shared/lib/paths";
import { createStore } from "../../../shared/lib/store";
import { parseRemotePath, remotePath } from "../../connections/model/remoteProjects";
import {
  carryFilingState,
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupWorkspaceRoot,
  saveProjectGroupAssignments,
} from "../../projects/model/projectGroups";
import {
  forgetFormerPaths,
  formerProjectPaths,
  isLocalProject,
  isRemoteProjectPath,
  knownProjectPaths,
  loadArchivedProjects,
  loadPinnedProjects,
  loadProjectRailOrder,
  loadRecents,
  looksLikeProject,
  normalizeProjectPath,
  notifyProjectPathsChanged,
  savePinnedProjects,
  saveProjectRailOrder,
  setArchivedProjectPin,
} from "../../projects/model/recents";
import { dismissedProjectIds, dismissProjectIds } from "./syncAutoAdded";
import { localMachineId } from "./syncMachineId";
import { readRailLayout } from "./syncMerge";
import { hasPulled, knownRecordIds, knownRecordValue, queueLocalChange } from "./syncPeerState";
import {
  canonicalHostPath,
  folderName,
  hostProjectId,
  isLocationProjectId,
  machineProjectId,
  machineProjectIdPrefix,
  projectIdLocation,
} from "./syncProjectId";
import type {
  SyncAssignmentValue,
  SyncProjectPathValue,
  SyncProjectValue,
  SyncRailLayoutValue,
  SyncRecord,
} from "./syncProtocol";

// Versioned: state written for the older name-based project ids is left behind unread.
const PROJECT_ID_KEY = "bycoda.sync.localProjectIds.v3";
const KNOWN_PATHS_KEY = "bycoda.sync.remoteProjectPaths.v2";
const REMOTE_GROUPS_KEY = "bycoda.projectRemoteGroups";
const DELETED_GROUPS_KEY = "bycoda.sync.deletedGroups.v1";
const HOST_ENVIRONMENT_KEY = "bycoda.sync.localHostEnvironmentId";
const RAIL_LAYOUT_ID = "rail";
const hostEnvironmentChanges = createStore();

/** Records which host serves this machine's filesystem: it names this
 * machine's folders in their project ids, and another desktop connected to
 * that host can open them remotely. The last known value is kept while the
 * local host is briefly unreachable. */
export function setLocalHostEnvironmentId(environmentId: string): void {
  let changed = false;
  try {
    if (localStorage.getItem(HOST_ENVIRONMENT_KEY) !== environmentId) {
      localStorage.setItem(HOST_ENVIRONMENT_KEY, environmentId);
      changed = true;
    }
  } catch {
    // ignored; folders keep their machine-based ids until it can be stored
  }
  if (changed) hostEnvironmentChanges.notify();
}

export const subscribeLocalHostEnvironment = hostEnvironmentChanges.subscribe;

export function localHostEnvironmentId(): string | undefined {
  try {
    return localStorage.getItem(HOST_ENVIRONMENT_KEY) || undefined;
  } catch {
    return undefined;
  }
}

function loadProjectIds(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PROJECT_ID_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [rawKey, id] of Object.entries(parsed)) {
      if (typeof id !== "string") continue;
      const key = pathKey(rawKey);
      if (!(key in out) || rawKey === key) out[key] = id;
    }
    return out;
  } catch {
    return {};
  }
}

/** Names nothing: the text reaches the machine's status and the log. */
export function syncStorageError(): Error {
  return new Error("Library sync progress could not be saved in this app. Retry sync.");
}

/**
 * Forgets a project id now instead of at the next capture, so a record that arrives first cannot
 * file the removed path again. Throws when that cannot be saved. Returns an undo.
 */
export function forgetProjectId(path: string): () => void {
  const ids = loadProjectIds();
  const { [pathKey(path)]: id, ...rest } = ids;
  if (!id) return () => {};
  dismissProjectIds([id]);
  saveProjectIds(rest);
  return () => saveProjectIds(ids);
}

/** Throws when the ids cannot be saved: what protects a project is found through them. */
function saveProjectIds(ids: Record<string, string>): void {
  try {
    const json = JSON.stringify(ids);
    if (localStorage.getItem(PROJECT_ID_KEY) !== json) localStorage.setItem(PROJECT_ID_KEY, json);
  } catch {
    throw syncStorageError();
  }
}

/** A project's id is where its folder is: the host serving that machine plus
 * the path there. A local folder and the same folder opened as `remote://`
 * on another desktop therefore share one id, and same-named folders on two
 * machines stay two projects. A desktop without a host of its own names its
 * folders by its machine id until it has one. */
export function projectIdForPath(path: string): string | undefined {
  return projectIdOn(path, localHostEnvironmentId(), localMachineId);
}

/** `projectIdForPath` over identities the caller already holds, safe during render. */
export function projectIdOn(
  path: string,
  environmentId: string | undefined,
  machineId: () => string,
): string | undefined {
  if (isRemoteProjectPath(path)) {
    const remote = parseRemotePath(path);
    return remote ? hostProjectId(remote.environmentId, remote.hostPath) : undefined;
  }
  return environmentId ? hostProjectId(environmentId, path) : machineProjectId(machineId(), path);
}

export type RemoteOnlyProject = {
  projectId: string;
  /** The folder's name, for display. */
  name: string;
  path: string;
  /** The host serving the machine the folder is on, when it has one. */
  hostEnvironmentId?: string;
  groupId?: string;
};

type KnownProjectPath = { path: string; archived: boolean; hostEnvironmentId?: string };
type KnownProjectPaths = Record<string, KnownProjectPath>;

function loadRecordMap<T>(key: string): Record<string, T> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, T>)
      : {};
  } catch {
    return {};
  }
}

function loadKnownProjectPaths(): KnownProjectPaths {
  return loadRecordMap<KnownProjectPath>(KNOWN_PATHS_KEY);
}

function saveKnownProjectPaths(value: KnownProjectPaths): void {
  try {
    localStorage.setItem(KNOWN_PATHS_KEY, JSON.stringify(value));
  } catch {
    // ignored; re-learned on the next pull
  }
}

function railProjectIds(): Set<string> {
  const ids = new Set<string>();
  for (const item of [...loadRecents(), ...loadArchivedProjects()]) {
    if (!looksLikeProject(item.path)) continue;
    const id = projectIdForPath(item.path);
    if (id) ids.add(id);
  }
  return ids;
}

/** Projects sync must not put on the rail: ones the user took off it,
 * including removals the next capture has not stored yet. */
function removedProjectIds(onRail: ReadonlySet<string>): Set<string> {
  const removed = dismissedProjectIds();
  for (const id of Object.values(loadProjectIds())) if (!onRail.has(id)) removed.add(id);
  return removed;
}

function offeredProjects(): [string, KnownProjectPath][] {
  const onRail = railProjectIds();
  const removed = removedProjectIds(onRail);
  const waits = filedInMissingGroup();
  return Object.entries(loadKnownProjectPaths()).filter(
    ([projectId, entry]) =>
      !waits(projectId) &&
      !onRail.has(projectId) &&
      !removed.has(projectId) &&
      !!entry &&
      typeof entry.path === "string" &&
      looksLikeProject(entry.path) &&
      !entry.archived,
  );
}

let knownHostEnvironments: ReadonlySet<string> | undefined;

/** The host environments of the machines saved on this desktop. */
export function setKnownHostEnvironments(environmentIds: Iterable<string>): void {
  knownHostEnvironments = new Set(environmentIds);
}

/**
 * Folders that a saved machine's current host holds, from its sync records or
 * this rail. A record for the same folder under an environment no saved
 * machine has came from that machine's previous host, which was reinstalled.
 */
function currentHostFolders(known: ReadonlySet<string>): Set<string> {
  const folders = new Set<string>();
  for (const entry of Object.values(loadKnownProjectPaths())) {
    if (
      entry?.hostEnvironmentId &&
      known.has(entry.hostEnvironmentId) &&
      typeof entry.path === "string"
    )
      folders.add(canonicalHostPath(entry.path));
  }
  for (const item of [...loadRecents(), ...loadArchivedProjects()]) {
    const remote = parseRemotePath(item.path);
    if (remote && known.has(remote.environmentId)) folders.add(canonicalHostPath(remote.hostPath));
  }
  return folders;
}

/**
 * Whether a Host filed the project in a group that has not arrived here. That group may be hidden
 * or locked, so the project is not shown until it does. Groups deleted since do not count.
 */
export function waitsForGroup(projectId: string): boolean {
  return filedInMissingGroup()(projectId);
}

/** `waitsForGroup` for many projects, reading what is saved once. */
function filedInMissingGroup(): (projectId: string) => boolean {
  const filed = loadRecordMap<string>(REMOTE_GROUPS_KEY);
  const present = new Set(loadProjectGroups().map((group) => group.id));
  const deleted = loadRecordMap<true>(DELETED_GROUPS_KEY);
  return (projectId) => {
    const groupId = filed[projectId];
    return typeof groupId === "string" && !present.has(groupId) && !deleted[groupId];
  };
}

/** Remembers which of the missing groups that projects are filed in were deleted. */
export function rememberDeletedGroups(isDeleted: (groupId: string) => boolean): void {
  const known = loadRecordMap<true>(DELETED_GROUPS_KEY);
  const present = new Set(loadProjectGroups().map((group) => group.id));
  const next = Object.fromEntries(
    Object.values(loadRecordMap<string>(REMOTE_GROUPS_KEY)).flatMap((groupId) =>
      typeof groupId === "string" && !present.has(groupId) && (known[groupId] || isDeleted(groupId))
        ? [[groupId, true as const]]
        : [],
    ),
  );
  if (Object.keys(next).length === 0 && Object.keys(known).length === 0) return;
  try {
    const json = JSON.stringify(next);
    if (localStorage.getItem(DELETED_GROUPS_KEY) === json) return;
    localStorage.setItem(DELETED_GROUPS_KEY, json);
    notifyProjectPathsChanged();
  } catch {
    // ignored; found again on the next capture, and the projects stay out of sight until then
  }
}

/** The group a Host last filed this project in, even when it is not on this rail yet. */
export function syncedProjectGroupId(projectId: string): string | undefined {
  const groupId = loadRecordMap<string>(REMOTE_GROUPS_KEY)[projectId];
  return typeof groupId === "string" ? groupId : undefined;
}

/** Synced projects on another machine (not archived there) that are not on
 * this machine's rail or in its archive, and that the user has not removed
 * from it. */
export function remoteOnlyProjects(): RemoteOnlyProject[] {
  const groupIds = loadRecordMap<string>(REMOTE_GROUPS_KEY);
  const ownEnvironmentId = localHostEnvironmentId();
  const known = knownHostEnvironments;
  const current = known
    ? currentHostFolders(ownEnvironmentId ? new Set([...known, ownEnvironmentId]) : known)
    : undefined;
  return (
    offeredProjects()
      // A folder on this machine's own host is adopted as a local project instead.
      .filter(([, entry]) => !ownEnvironmentId || entry.hostEnvironmentId !== ownEnvironmentId)
      // A previous host's copy of a folder its machine's current host also has.
      .filter(
        ([, entry]) =>
          !known ||
          !current ||
          !entry.hostEnvironmentId ||
          known.has(entry.hostEnvironmentId) ||
          !current.has(canonicalHostPath(entry.path)),
      )
      .map(([projectId, entry]) => ({
        projectId,
        name: folderName(entry.path),
        path: entry.path,
        ...(typeof groupIds[projectId] === "string" ? { groupId: groupIds[projectId] } : {}),
        ...(entry.hostEnvironmentId ? { hostEnvironmentId: entry.hostEnvironmentId } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId))
  );
}

/** A synced project by id, also when the user took it off this rail: what an explicit open and a
 * workspace header, which has no row of its own to bring back, look up. */
export function syncedProject(projectId: string): RemoteOnlyProject | undefined {
  const entry = loadKnownProjectPaths()[projectId];
  if (typeof entry?.path !== "string" || !looksLikeProject(entry.path) || entry.archived)
    return undefined;
  return {
    projectId,
    name: folderName(entry.path),
    path: entry.path,
    ...(entry.hostEnvironmentId ? { hostEnvironmentId: entry.hostEnvironmentId } : {}),
  };
}

/** Synced projects whose folder is on this machine (their record names this
 * machine's own host) but that are not on its rail or in its archive: another
 * desktop opened the folder remotely. Excludes ones the user removed here. */
export function locallyAdoptableProjects(): { projectId: string; path: string }[] {
  const ownEnvironmentId = localHostEnvironmentId();
  if (!ownEnvironmentId) return [];
  return offeredProjects()
    .filter(([, entry]) => entry.hostEnvironmentId === ownEnvironmentId)
    .map(([projectId, entry]) => ({ projectId, path: entry.path }));
}

/** This machine's full pathKey→projectId map, for callers that need to turn
 * a `projectGroupAssignments` or appearance key into the sync id for that
 * same project. Covers local folders and `remote://` rail projects. */
export function localProjectIdsByPath(): Record<string, string> {
  return loadProjectIds();
}

/** The rail path that a project on another machine has, or would have, here. */
export function remoteOnlyProjectPath(
  project: Pick<RemoteOnlyProject, "hostEnvironmentId" | "path">,
): string {
  return project.hostEnvironmentId && project.hostEnvironmentId !== localHostEnvironmentId()
    ? remotePath(project.hostEnvironmentId, project.path)
    : project.path;
}

/** The path key that each project id has, or would have, in this rail. */
export function railKeyLookup(): (projectId: string) => string | undefined {
  const onRail = new Map<string, string>();
  for (const [key, id] of Object.entries(loadProjectIds())) onRail.set(id, key);
  for (const path of knownProjectPaths()) {
    const id = projectIdForPath(path);
    if (id) onRail.set(id, pathKey(path));
  }
  const known = loadKnownProjectPaths();
  return (projectId) => {
    const key = onRail.get(projectId);
    if (key) return key;
    const location = known[projectId] ?? projectIdLocation(projectId);
    if (typeof location?.path !== "string") return undefined;
    if ("machineId" in location && location.machineId !== localMachineId()) return undefined;
    return pathKey(remoteOnlyProjectPath(location));
  };
}

/** The reverse lookup: which rail pathKey (if any) this machine has for a
 * given projectId. Used to apply an incoming record, which only carries the
 * projectId. */
export function localPathKeyForProjectId(projectId: string): string | undefined {
  for (const [key, id] of Object.entries(loadProjectIds())) {
    if (id === projectId) return key;
  }
  return undefined;
}

/** Hide an unopened suggestion on this desktop without touching its source. */
export function dismissRemoteProject(projectId: string): void {
  dismissRemoteProjects([projectId]);
}

/** Hide a selection with one persisted update and one rail notification. */
export function dismissRemoteProjects(projectIds: readonly string[]): void {
  const offered = new Set(offeredProjects().map(([id]) => id));
  const ids = [...new Set(projectIds)].filter((id) => offered.has(id));
  if (!ids.length) return;
  dismissProjectIds(ids);
  notifyProjectPathsChanged();
}

/** The local path (as stored) this machine has for a projectId, if any. */
export function localPathForProjectId(projectId: string): string | undefined {
  const key = localPathKeyForProjectId(projectId);
  if (!key) return undefined;
  return knownProjectPaths().find((path) => pathKey(path) === key);
}

function pathsToIds(paths: readonly string[]): string[] {
  const ids = loadProjectIds();
  return paths.flatMap((path) => {
    const id = ids[pathKey(path)];
    return id ? [id] : [];
  });
}

/** The last host layout, without ids that can never resolve again: those of
 * the older name-based scheme, and this desktop's own machine-based ids once
 * it has a host. */
function lastHostLayout(
  known: SyncRailLayoutValue,
  hostEnvironmentId: string | undefined,
): SyncRailLayoutValue {
  const ownMachinePrefix = machineProjectIdPrefix(localMachineId());
  const resolves = (id: string) =>
    isLocationProjectId(id) && !(hostEnvironmentId && id.startsWith(ownMachinePrefix));
  return { order: known.order.filter(resolves), pinned: known.pinned.filter(resolves) };
}

/** Merges the local rail order/pins into the last host layout so that, when
 * nothing changed locally, the result equals the host layout exactly. Ids
 * this machine does not own keep their host positions. */
export function mergeRailLayout(
  host: SyncRailLayoutValue,
  localOrderIds: readonly string[],
  localPinnedIds: readonly string[],
  owned: ReadonlySet<string>,
): SyncRailLayoutValue {
  const localOrder = localOrderIds.filter(
    (id, i) => owned.has(id) && localOrderIds.indexOf(id) === i,
  );
  const hostSet = new Set(host.order);
  const localInHost = localOrder.filter((id) => hostSet.has(id));
  const inLocal = new Set(localInHost);
  const queue = [...localInHost];
  const order = host.order.map((id) => (owned.has(id) && inLocal.has(id) ? queue.shift()! : id));
  for (const id of localOrder) if (!hostSet.has(id)) order.push(id);

  const localPinned = new Set(localPinnedIds.filter((id) => owned.has(id)));
  const pinned = host.pinned.filter((id) => !owned.has(id) || localPinned.has(id));
  const pinnedSet = new Set(pinned);
  for (const id of localPinnedIds) {
    if (localPinned.has(id) && !pinnedSet.has(id)) {
      pinned.push(id);
      pinnedSet.add(id);
    }
  }
  return { order, pinned };
}

const railOwnedKey = (machineId: string) => `bycoda.sync.railOwned.v2:${machineId}`;

/** Ids whose rail slot this machine has already taken over from the peer. */
function loadRailOwned(machineId: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(railOwnedKey(machineId)) ?? "[]");
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function saveRailOwned(machineId: string, ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(railOwnedKey(machineId), JSON.stringify([...ids]));
  } catch {
    // ignored; the ids are adopted again next capture, which is idempotent
  }
}

function idsToPaths(ids: readonly string[]): string[] {
  return ids.flatMap((id) => {
    const path = localPathForProjectId(id);
    return path ? [path] : [];
  });
}

function activeIdsToPaths(ids: readonly string[]): string[] {
  const archived = new Set(loadArchivedProjects().map((item) => pathKey(item.path)));
  return idsToPaths(ids).filter((path) => !archived.has(pathKey(path)));
}

function applyRailOrder(order: readonly string[]): void {
  const synced = activeIdsToPaths(order);
  const included = new Set(synced.map(pathKey));
  saveProjectRailOrder([
    ...synced,
    ...loadProjectRailOrder().filter((path) => !included.has(pathKey(path))),
  ]);
}

/** A project whose id moved to another rail path (a `remote://` entry for a
 * folder on this machine replaced by the folder itself, or back) keeps its
 * group, so the next assignment capture does not read the move as the user
 * taking it out of the group. */
function carryAssignments(previous: Record<string, string>, next: Record<string, string>): void {
  const previousKeyById = new Map(Object.entries(previous).map(([key, id]) => [id, key]));
  const moved = Object.entries(next).flatMap(([key, id]) => {
    const oldKey = previousKeyById.get(id);
    return oldKey && oldKey !== key ? [[oldKey, key] as const] : [];
  });
  if (moved.length === 0) return;
  const assignments = loadProjectGroupAssignments();
  let changed = false;
  for (const [oldKey, key] of moved) {
    if (!assignments[oldKey] || assignments[key]) continue;
    if (!carryFilingState(oldKey, key)) throw syncStorageError();
    assignments[key] = assignments[oldKey];
    changed = true;
  }
  if (changed && !saveProjectGroupAssignments(assignments)) throw syncStorageError();
}

/** Queues this machine's rail projects and current rail layout (as project
 * ids) for the given peer. A project's projectPath record is stored under its
 * id, so the machine that holds the folder and a desktop that opened it
 * remotely describe it with one record. The holder keeps it current; a
 * desktop that opened it remotely only announces a folder the host has no
 * record of, so the holder learns of a folder it never opened itself.
 * Safe to call often: queueLocalChange drops any op whose value already
 * matches what the host has. */
export function captureLocalProjectChanges(machineId: string): void {
  const railPaths = [
    ...loadRecents().map((item) => item.path),
    ...loadArchivedProjects().map((item) => item.path),
    ...loadProjectGroups().flatMap((group) => {
      const root = group.workspaceFile && projectGroupWorkspaceRoot(group);
      return root ? [root] : [];
    }),
  ];
  const recentKeys = new Set(loadRecents().map((item) => pathKey(item.path)));
  const archived = new Set(loadArchivedProjects().map((item) => pathKey(item.path)));
  const hostEnvironmentId = localHostEnvironmentId();
  const owners: Record<string, string> = {};
  const claimed = new Set<string>();
  /** Non-archived projects currently on this rail; archived projects never claim rail layout slots or pins. */
  const activeClaimed = new Set<string>();
  const claim = (path: string): string | undefined => {
    const key = pathKey(path);
    if (key in owners) return undefined;
    const projectId = projectIdForPath(path);
    if (!projectId || claimed.has(projectId)) return undefined;
    claimed.add(projectId);
    if (recentKeys.has(key) && !archived.has(key)) activeClaimed.add(projectId);
    owners[key] = projectId;
    return projectId;
  };
  for (const path of railPaths.filter(isLocalProject)) {
    const projectId = claim(path);
    if (!projectId) continue;
    const projectValue: SyncProjectValue = { id: projectId, createdAt: 0 };
    queueLocalChange(machineId, "project", projectId, projectValue);
    // `archived` is the state on the machine that holds the folder, and only
    // that machine writes it: what another desktop archives stays its own.
    const pathValue: SyncProjectPathValue = {
      projectId,
      path: normalizeProjectPath(path),
      archived: archived.has(pathKey(path)),
      ...(hostEnvironmentId ? { hostEnvironmentId } : { machineId: localMachineId() }),
    };
    queueLocalChange(machineId, "projectPath", projectId, pathValue);
  }
  for (const path of railPaths) {
    if (!isRemoteProjectPath(path) || !looksLikeProject(path)) continue;
    const projectId = claim(path);
    if (!projectId) continue;
    const remote = parseRemotePath(path);
    if (!remote || remote.environmentId === hostEnvironmentId || archived.has(pathKey(path)))
      continue;
    if (knownRecordValue(machineId, "projectPath", projectId) != null) continue;
    const projectValue: SyncProjectValue = { id: projectId, createdAt: 0 };
    queueLocalChange(machineId, "project", projectId, projectValue);
    const pathValue: SyncProjectPathValue = {
      projectId,
      hostEnvironmentId: remote.environmentId,
      path: remote.hostPath,
      archived: false,
    };
    queueLocalChange(machineId, "projectPath", projectId, pathValue);
  }
  forgetFormerPaths(new Set(Object.keys(owners)));
  for (const path of Object.keys(formerProjectPaths())) {
    // The folder left this path. The record stays, so that no other computer announces it again.
    const id = isLocalProject(path) ? projectIdForPath(path) : undefined;
    const value =
      id && (knownRecordValue(machineId, "projectPath", id) as SyncProjectPathValue | null);
    if (id && value) queueLocalChange(machineId, "projectPath", id, { ...value, archived: true });
  }
  const previous = loadProjectIds();
  carryAssignments(previous, owners);
  dismissProjectIds(Object.values(previous).filter((id) => !claimed.has(id)));
  saveProjectIds(owners);
  if (hostEnvironmentId) {
    // Records pushed while this desktop had no host describe the same folders
    // under ids nothing resolves any more.
    const ownMachinePrefix = machineProjectIdPrefix(localMachineId());
    for (const id of knownRecordIds(machineId, "projectPath")) {
      if (id.startsWith(ownMachinePrefix)) queueLocalChange(machineId, "projectPath", id, null);
    }
  }
  // An empty or smaller local layout must not replace a host layout this machine has not read yet.
  if (!hasPulled(machineId)) return;
  const host = lastHostLayout(
    readRailLayout(knownRecordValue(machineId, "railLayout", RAIL_LAYOUT_ID)),
    hostEnvironmentId,
  );
  // A project that just appeared here takes the slot and pin the host already
  // has for it; only later edits made on this machine count as local changes.
  const railOwned = loadRailOwned(machineId);
  const inHost = new Set([...host.order, ...host.pinned]);
  const adopted = new Set([...activeClaimed].filter((id) => !railOwned.has(id) && inHost.has(id)));
  const owned =
    adopted.size > 0 ? new Set([...activeClaimed].filter((id) => !adopted.has(id))) : activeClaimed;
  const layout = mergeRailLayout(
    host,
    pathsToIds(loadProjectRailOrder()),
    pathsToIds(loadPinnedProjects()),
    owned,
  );
  if (adopted.size > 0) {
    applyRailOrder(layout.order);
    const pins = loadPinnedProjects();
    const pinnedKeys = new Set(pins.map(pathKey));
    const newPins = activeIdsToPaths(layout.pinned.filter((id) => adopted.has(id))).filter(
      (path) => !pinnedKeys.has(pathKey(path)),
    );
    if (newPins.length > 0) savePinnedProjects([...pins, ...newPins]);
  }
  if (
    activeClaimed.size !== railOwned.size ||
    [...activeClaimed].some((id) => !railOwned.has(id))
  ) {
    saveRailOwned(machineId, activeClaimed);
  }
  queueLocalChange(machineId, "railLayout", RAIL_LAYOUT_ID, layout);
}

/** The id a projectPath record's own fields give it. A record stored under
 * any other id (the older name-based scheme) is not trusted. */
function recordProjectId(value: SyncProjectPathValue): string | undefined {
  if (typeof value.path !== "string" || !value.path) return undefined;
  if (typeof value.hostEnvironmentId === "string" && value.hostEnvironmentId)
    return hostProjectId(value.hostEnvironmentId, value.path);
  if (typeof value.machineId === "string" && value.machineId)
    return machineProjectId(value.machineId, value.path);
  return undefined;
}

/**
 * Follows pins that other computers changed on projects archived here, so unarchiving restores the
 * newest choice. `before` is the last layout read from the Host and `after` the one it holds now; a
 * pin the Host never had stays as it is here.
 */
export function followArchivedPins(before: unknown, after: unknown): void {
  const was = new Set(readRailLayout(before).pinned);
  const now = new Set(readRailLayout(after).pinned);
  const ids = loadProjectIds();
  for (const { path } of loadArchivedProjects()) {
    const id = ids[pathKey(path)];
    if (id && was.has(id) !== now.has(id)) setArchivedProjectPin(path, now.has(id));
  }
}

/** Applies incoming projectPath/railLayout records. Every project folder the
 * host knows is remembered, so the rail can offer the ones missing here:
 * opened remotely when their host is connected to this desktop, adopted as a
 * local project when the folder is on this machine, otherwise a placeholder. */
export function applyRemoteProjectRecords(machineId: string, records: readonly SyncRecord[]): void {
  const known = loadKnownProjectPaths();
  const assignments = records.filter((record) => record.table === "assignment");
  if (assignments.length > 0) {
    const remoteGroups = loadRecordMap<string>(REMOTE_GROUPS_KEY);
    let changed = false;
    for (const { id, value } of assignments) {
      if (!isLocationProjectId(id)) continue;
      const groupId = (value as SyncAssignmentValue | null)?.groupId;
      if (typeof groupId === "string" && groupId && remoteGroups[id] !== groupId) {
        remoteGroups[id] = groupId;
        changed = true;
      } else if (value === null && typeof remoteGroups[id] === "string") {
        delete remoteGroups[id];
        changed = true;
      }
    }
    if (changed) {
      try {
        localStorage.setItem(REMOTE_GROUPS_KEY, JSON.stringify(remoteGroups));
        notifyProjectPathsChanged();
      } catch {
        // A project shown later is filed by this map first, so its record must be read again.
        throw syncStorageError();
      }
    }
  }
  const ownMachinePrefix = machineProjectIdPrefix(localMachineId());
  let knownChanged = false;
  for (const record of records) {
    if (record.table === "projectPath") {
      if (!isLocationProjectId(record.id) || record.id.startsWith(ownMachinePrefix)) continue;
      const value = record.value as SyncProjectPathValue | null;
      if (!value) {
        if (record.id in known) {
          delete known[record.id];
          knownChanged = true;
        }
        continue;
      }
      if (recordProjectId(value) !== record.id) continue;
      known[record.id] = {
        path: value.path,
        archived: value.archived === true,
        ...(value.hostEnvironmentId ? { hostEnvironmentId: value.hostEnvironmentId } : {}),
      };
      knownChanged = true;
    } else if (record.table === "railLayout") {
      const value = record.value as SyncRailLayoutValue | null;
      if (!value || !Array.isArray(value.order) || !Array.isArray(value.pinned)) continue;
      const layout = readRailLayout(value);
      const before = readRailLayout(knownRecordValue(machineId, "railLayout", RAIL_LAYOUT_ID));
      applyRailOrder(layout.order);
      // A pin of a project that neither this layout nor the one before it covers (no id here, or
      // not pushed yet) is kept. One that was pinned before and is not now was unpinned.
      const ids = loadProjectIds();
      const covered = new Set([...layout.order, ...layout.pinned, ...before.pinned]);
      const keptPins = loadPinnedProjects().filter((path) => {
        const id = ids[pathKey(path)];
        return !id || !covered.has(id);
      });
      savePinnedProjects([...activeIdsToPaths(layout.pinned), ...keptPins]);
    }
    // "project" records carry only an id, nothing to apply locally.
  }
  if (knownChanged) {
    saveKnownProjectPaths(known);
    notifyProjectPathsChanged();
  }
}
