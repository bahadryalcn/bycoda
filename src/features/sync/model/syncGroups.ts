import {
  automaticFilingKeys,
  loadProjectGroupAssignments,
  loadProjectGroups,
  ownerFilingChoices,
  projectGroupIncludesWorkspaceRoot,
  projectGroupWorkspaceRoot,
  projectGroupsReadable,
  reorderProjectGroups,
  saveProjectGroupAssignments,
  saveProjectGroups,
  type ProjectGroup,
} from "../../projects/public/projectGroups";
import { knownProjectPaths } from "../../projects/public/recents";
import { pathKey } from "../../../shared/lib/paths";
import {
  localPathKeyForProjectId,
  localProjectIdsByPath,
  projectIdForPath,
  syncStorageError,
} from "./syncProjects";
import { isLocationProjectId } from "./syncProjectId";
import { localMachineId } from "./syncMachineId";
import { mergeIdOrder } from "./syncOrder";
import {
  hasPulled,
  knownRecordIds,
  knownRecordValue,
  pendingLocalChange,
  queueLocalChange,
} from "./syncPeerState";
import type {
  SyncAssignmentValue,
  SyncGroupOrderValue,
  SyncGroupValue,
  SyncRecord,
  SyncWorkspaceLayoutValue,
} from "./syncProtocol";

type SeenKind = "seenGroups" | "seenAssignments";

// Assignments are keyed by project id, whose scheme changed; group ids did not.
const SEEN_ASSIGNMENTS_PREFIX = "bycoda.sync.seenAssignments.v2:";

function seenKey(kind: SeenKind, machineId: string): string {
  return kind === "seenAssignments"
    ? `${SEEN_ASSIGNMENTS_PREFIX}${machineId}`
    : `bycoda.sync.${kind}:${machineId}`;
}

/** Throws when the value cannot be saved, so the cycle stops before it commits a revision. */
function saveSyncItem(key: string, value: unknown): void {
  const json = JSON.stringify(value);
  try {
    if (localStorage.getItem(key) !== json) localStorage.setItem(key, json);
  } catch {
    throw syncStorageError();
  }
}

/** Ids this machine has itself held locally. Only those may be tombstoned:
 * a record merely absent here may be another machine's data. */
function loadSeen(kind: SeenKind, machineId: string): Set<string> {
  return readSeen(seenKey(kind, machineId));
}

function readSeen(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function saveSeen(kind: SeenKind, machineId: string, ids: Set<string>): void {
  saveSyncItem(seenKey(kind, machineId), [...ids]);
}

/**
 * Saves filings with the ids seen here. Ids of removed or waiting filings leave first and new
 * ones join last, so stopping after any save never reads as the owner taking a project out.
 */
function saveFilings(
  machineId: string,
  seen: Set<string>,
  assignments: Record<string, string> | undefined,
): void {
  const held = [...loadSeen("seenAssignments", machineId)].filter((id) => seen.has(id));
  saveSeen("seenAssignments", machineId, new Set(held));
  if (assignments && !saveProjectGroupAssignments(assignments)) throw syncStorageError();
  saveSeen("seenAssignments", machineId, seen);
}

/**
 * Forgets on every Host that the project at `path` was filed here, so its missing filing never
 * reads as the owner taking it out. Offline Hosts count too: they may not be read again before a
 * project is opened at this path. Throws when that cannot be saved.
 */
export function forgetSeenProject(path: string): void {
  const ids = [localProjectIdsByPath()[pathKey(path)], projectIdForPath(path)];
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith(SEEN_ASSIGNMENTS_PREFIX)) keys.push(key);
  }
  for (const key of keys)
    saveSyncItem(
      key,
      [...readSeen(key)].filter((id) => !ids.includes(id)),
    );
}

type HostFilings = {
  /** The owner's choices that this Host's last capture read. Newer ones beat a late read. */
  choices: Readonly<Record<string, number>>;
  /**
   * Filings kept here while this Host's group is missing, by project id. Each counts only for
   * this Host, and only while the group and the owner's last choice are still the same.
   */
  waiting: Record<string, { groupId: string; choice: number }>;
};

/** Undefined before the first save. Unreadable details stop sync: they may hide an owner's move. */
function loadHostFilings(machineId: string): HostFilings | undefined {
  const raw = localStorage.getItem(`bycoda.sync.filings:${machineId}`);
  if (raw === null) return undefined;
  try {
    const { choices, waiting } = JSON.parse(raw) as HostFilings;
    if (choices && waiting && typeof choices === "object" && typeof waiting === "object")
      return { choices, waiting };
  } catch {
    // Reported below without the stored text.
  }
  throw new Error("Library sync stopped because saved group details could not be read.");
}

function saveHostFilings(machineId: string, filings: HostFilings): void {
  saveSyncItem(`bycoda.sync.filings:${machineId}`, filings);
}

/**
 * Before the first pull from a Host, which comes before its first capture: remembers the owner's
 * choices so far. Kept when an interrupted first pull runs again.
 */
export function rememberOwnerChoices(machineId: string): void {
  if (!loadHostFilings(machineId))
    saveHostFilings(machineId, { choices: ownerFilingChoices(), waiting: {} });
}

const GROUP_ORDER_ID = "groups";

function lastHostGroupOrder(machineId: string): string[] {
  const known = knownRecordValue(machineId, "groupOrder", GROUP_ORDER_ID) as
    | { order?: unknown }
    | null
    | undefined;
  const order = known?.order;
  return Array.isArray(order) ? order.filter((id): id is string => typeof id === "string") : [];
}

/** Drops per-machine fields. The portable workspace layout has its own record. */
function syncableGroup(
  group: SyncGroupValue & Pick<ProjectGroup, "syncedWorkspace">,
  projectIds?: Record<string, string>,
): SyncGroupValue {
  const {
    workspaceFile: _file,
    workspaceFolders: _folders,
    collapsed: _collapsed,
    syncedWorkspace: _syncedWorkspace,
    ...rest
  } = group;
  if (projectIds && Array.isArray(group.memberOrder)) {
    rest.memberOrder = group.memberOrder.map((key) =>
      typeof projectIds[key] === "string" ? projectIds[key] : key,
    );
  }
  return rest;
}

function captureWorkspaceLayout(
  machineId: string,
  group: ProjectGroup,
  projectIds: Record<string, string>,
): void {
  if (group.workspaceFile) {
    const root = projectGroupWorkspaceRoot(group);
    if (!root) return;
    const rootKey = pathKey(root);
    const rootProjectId = projectIds[rootKey];
    if (!rootProjectId) return;
    const sourceMachineId = localMachineId();
    const known = knownRecordValue(machineId, "workspaceLayout", group.id) as
      | SyncWorkspaceLayoutValue
      | null
      | undefined;
    // Desktops may independently link the same named group to different folders.
    // Each keeps its local link and the first published layout serves other desktops.
    if (known?.sourceMachineId && known.sourceMachineId !== sourceMachineId) return;
    const includesRoot = projectGroupIncludesWorkspaceRoot(group);
    queueLocalChange(machineId, "workspaceLayout", group.id, {
      rootProjectId,
      includesRoot,
      sourceMachineId,
    });
  } else if (group.syncedWorkspace !== undefined) {
    const workspace = group.syncedWorkspace;
    queueLocalChange(
      machineId,
      "workspaceLayout",
      group.id,
      workspace && {
        rootProjectId: workspace.rootProjectId,
        includesRoot: workspace.includesRoot,
        ...(workspace.sourceMachineId ? { sourceMachineId: workspace.sourceMachineId } : {}),
      },
    );
  }
}

/** Resolve layout references after a pull or after projects become available on the rail. */
function applyWorkspaceLayouts(machineId: string, records: readonly SyncRecord[] = []): void {
  const incoming = new Map(
    records
      .filter((record) => record.table === "workspaceLayout")
      .map((record) => [record.id, record.value]),
  );
  const assignments = new Map(
    records
      .filter((record) => record.table === "assignment")
      .map((record) => [record.id, record.value as SyncAssignmentValue | null]),
  );
  const paths = new Map<string, string>();
  const projectIds = localProjectIdsByPath();
  for (const path of knownProjectPaths()) {
    const projectId = projectIds[pathKey(path)];
    if (projectId) paths.set(projectId, path);
  }
  let changed = false;
  const groups = loadProjectGroups().map((group) => {
    if (group.workspaceFile) return group;
    const current = group.syncedWorkspace;
    // A locally recorded unlink or edit stays pending until its operation is applied.
    const value = (
      incoming.has(group.id)
        ? incoming.get(group.id)
        : current === undefined
          ? knownRecordValue(machineId, "workspaceLayout", group.id)
          : current
    ) as SyncWorkspaceLayoutValue | null | undefined;
    if (value === null) {
      if (current === null) return group;
      changed = true;
      return { ...group, syncedWorkspace: null };
    }
    if (
      !value ||
      typeof value.rootProjectId !== "string" ||
      !isLocationProjectId(value.rootProjectId) ||
      typeof value.includesRoot !== "boolean"
    )
      return group;
    const { rootProjectId, includesRoot } = value;
    const sourceMachineId =
      typeof value.sourceMachineId === "string" ? value.sourceMachineId : undefined;
    const path = paths.get(rootProjectId);
    const assignment = assignments.has(rootProjectId)
      ? assignments.get(rootProjectId)
      : (knownRecordValue(machineId, "assignment", rootProjectId) as
          | SyncAssignmentValue
          | null
          | undefined);
    const parentId =
      typeof assignment?.groupId === "string"
        ? assignment.groupId
        : assignment === undefined && current?.rootProjectId === rootProjectId
          ? current.parentId
          : undefined;
    if (
      current?.rootProjectId === rootProjectId &&
      current.includesRoot === includesRoot &&
      current.sourceMachineId === sourceMachineId &&
      current.path === path &&
      current.parentId === parentId
    )
      return group;
    changed = true;
    return {
      ...group,
      syncedWorkspace: { rootProjectId, includesRoot, sourceMachineId, path, parentId },
    };
  });
  if (changed && !saveProjectGroups(groups)) throw syncStorageError();
}

/** Queues every local group, and every assignment this machine can resolve
 * to a project sync id (`pathToProjectId`, from Task 7's id cache; an
 * assignment whose path has no id yet is simply skipped this cycle). */
export function captureLocalGroupChanges(
  machineId: string,
  pathToProjectId: Record<string, string> = {},
  supportsWorkspaceLayout = true,
): void {
  // A store that cannot be read says nothing about what the owner deleted: queue no tombstones.
  if (!projectGroupsReadable()) return;
  applyWorkspaceLayouts(machineId);
  const localGroups = loadProjectGroups();
  const seen = loadSeen("seenGroups", machineId);
  const localIds = new Set(localGroups.map((group) => group.id));
  for (const group of localGroups) {
    queueLocalChange(
      machineId,
      "group",
      group.id,
      syncableGroup(group, supportsWorkspaceLayout ? pathToProjectId : undefined),
    );
    if (supportsWorkspaceLayout) captureWorkspaceLayout(machineId, group, pathToProjectId);
    seen.add(group.id);
  }
  for (const id of knownRecordIds(machineId, "group")) {
    if (seen.has(id) && !localIds.has(id)) {
      queueLocalChange(machineId, "group", id, null);
      if (supportsWorkspaceLayout && knownRecordValue(machineId, "workspaceLayout", id) != null)
        queueLocalChange(machineId, "workspaceLayout", id, null);
    }
  }
  saveSeen("seenGroups", machineId, seen);
  // An empty or smaller local order must not replace a host order this machine has not read yet.
  if (hasPulled(machineId)) {
    const order: SyncGroupOrderValue = {
      order: mergeIdOrder(
        lastHostGroupOrder(machineId),
        localGroups.map((group) => group.id),
        localIds,
      ),
    };
    queueLocalChange(machineId, "groupOrder", GROUP_ORDER_ID, order);
  }
  captureAssignments(machineId, pathToProjectId, localIds);
}

/** The Host's filing of a project, unless the Host has deleted its group. */
function hostFiling(
  machineId: string,
  projectId: string,
  localGroupIds: ReadonlySet<string>,
): SyncAssignmentValue | undefined {
  const value = knownRecordValue(machineId, "assignment", projectId) as
    | SyncAssignmentValue
    | null
    | undefined;
  if (typeof value?.groupId !== "string") return undefined;
  return localGroupIds.has(value.groupId) ||
    knownRecordValue(machineId, "group", value.groupId) !== null
    ? { projectId, groupId: value.groupId }
    : undefined;
}

function captureAssignments(
  machineId: string,
  pathToProjectId: Record<string, string>,
  localGroupIds: ReadonlySet<string>,
): void {
  const assignments = loadProjectGroupAssignments();
  // A project that left this computer was not taken out of its group here.
  const keyById = new Map(Object.entries(pathToProjectId).map(([key, id]) => [id, key]));
  const seen = new Set([...loadSeen("seenAssignments", machineId)].filter((id) => keyById.has(id)));
  const assigned = new Set<string>();
  const imported = automaticFilingKeys(assignments);
  const choices = ownerFilingChoices();
  const waiting: HostFilings["waiting"] = {};
  for (const [projectId, entry] of Object.entries(loadHostFilings(machineId)?.waiting ?? {})) {
    const key = keyById.get(projectId);
    if (key && assignments[key] === entry.groupId && (choices[key] ?? 0) === entry.choice)
      waiting[projectId] = entry;
  }
  let adopted = false;
  for (const [pathKeyValue, groupId] of Object.entries(assignments)) {
    const projectId = pathToProjectId[pathKeyValue];
    if (!projectId) continue;
    assigned.add(projectId);
    const automatic = imported.has(pathKeyValue) || projectId in waiting;
    if (automatic) {
      const queued = pendingLocalChange(machineId, "assignment", projectId);
      if (queued && !queued.automatic) {
        // The owner's unsent move or removal goes first.
        if (queued.value) seen.add(projectId);
        continue;
      }
      const hostValue = hostFiling(machineId, projectId, localGroupIds);
      if (hostValue && hostValue.groupId !== groupId) {
        // An automatic filing never replaces another computer's, whatever was read or queued
        // before.
        if (queued) queueLocalChange(machineId, "assignment", projectId, hostValue, true);
        if (localGroupIds.has(hostValue.groupId)) {
          assignments[pathKeyValue] = hostValue.groupId;
          seen.add(projectId);
          adopted = true;
        } else {
          // Its group has not arrived: keep this filing here, unsent, until it does.
          seen.delete(projectId);
        }
        continue;
      }
    }
    const value: SyncAssignmentValue = { projectId, groupId };
    queueLocalChange(machineId, "assignment", projectId, value, automatic);
    seen.add(projectId);
  }
  const known = new Set(knownRecordIds(machineId, "assignment"));
  for (const [pathKeyValue, projectId] of Object.entries(pathToProjectId)) {
    if (assigned.has(projectId) || !known.has(projectId)) continue;
    if (seen.has(projectId)) {
      // Assigned here before and no longer: a deliberate local removal.
      queueLocalChange(machineId, "assignment", projectId, null);
      seen.delete(projectId);
      continue;
    }
    // Never assigned here: the host's assignment arrived before this machine
    // had the folder, so take it over instead of deleting it.
    const hostValue = knownRecordValue(machineId, "assignment", projectId) as
      | SyncAssignmentValue
      | null
      | undefined;
    if (
      hostValue &&
      typeof hostValue.groupId === "string" &&
      localGroupIds.has(hostValue.groupId)
    ) {
      assignments[pathKeyValue] = hostValue.groupId;
      assigned.add(projectId);
      seen.add(projectId);
      adopted = true;
    }
  }
  saveFilings(machineId, seen, adopted ? assignments : undefined);
  saveHostFilings(machineId, { choices, waiting });
}

/** Applies incoming group and assignment records. A group tombstone
 * removes the group (its assignment, if any, is cleared the same way
 * `deleteProjectGroup` does locally). An assignment's sync id is always
 * the projectId it is for (see `captureLocalGroupChanges`); it is applied
 * through `localPathKeyForProjectId`, and skipped when this machine has no
 * local path for that projectId, or no such group, yet. A later capture adopts
 * it once both are here. Until then a filing made here stays, but is not sent
 * to this Host. A filing the owner changed since this Host's last capture is
 * left alone: the record is older than their choice, which the next capture sends.
 * `collapsed` is this machine's own UI state and survives every apply.
 * Throws when anything cannot be saved, so the records are read again. */
export function applyRemoteGroupRecords(machineId: string, records: readonly SyncRecord[]): void {
  const groupRecords = records.filter((record) => record.table === "group");
  const assignmentRecords = records.filter((record) => record.table === "assignment");
  // Read before any group changes.
  const previous = loadProjectGroupAssignments();
  const choices = assignmentRecords.length > 0 ? ownerFilingChoices() : {};
  const hostFilings = assignmentRecords.length > 0 ? loadHostFilings(machineId) : undefined;
  if (groupRecords.length > 0) {
    let groups = loadProjectGroups();
    const seen = loadSeen("seenGroups", machineId);
    for (const record of groupRecords) {
      const value = record.value as SyncGroupValue | null;
      const index = groups.findIndex((group) => group.id === record.id);
      if (!value) {
        if (index >= 0) groups = groups.filter((_, i) => i !== index);
      } else if (index >= 0) {
        const { workspaceFile, workspaceFolders, syncedWorkspace, collapsed } = groups[index];
        const merged: ProjectGroup = {
          ...syncableGroup(value),
          collapsed,
          syncedWorkspace,
          ...(workspaceFile ? { workspaceFile, workspaceFolders } : {}),
        };
        groups = groups.map((group, i) => (i === index ? merged : group));
        seen.add(record.id);
      } else {
        groups = [...groups, { ...syncableGroup(value), collapsed: false }];
        seen.add(record.id);
      }
    }
    if (!saveProjectGroups(groups)) throw syncStorageError();
    saveSeen("seenGroups", machineId, seen);
    if (!saveProjectGroupAssignments(loadProjectGroupAssignments())) throw syncStorageError();
  }
  const orderValue = records.find((record) => record.table === "groupOrder")?.value as
    | SyncGroupOrderValue
    | null
    | undefined;
  if (orderValue && Array.isArray(orderValue.order)) {
    const localIds = loadProjectGroups().map((group) => group.id);
    const local = new Set(localIds);
    const remote = orderValue.order.filter(
      (id, i) => local.has(id) && orderValue.order.indexOf(id) === i,
    );
    const included = new Set(remote);
    if (!reorderProjectGroups([...remote, ...localIds.filter((id) => !included.has(id))]))
      throw syncStorageError();
  }
  if (
    groupRecords.length ||
    assignmentRecords.length ||
    records.some(({ table }) => table === "workspaceLayout")
  )
    applyWorkspaceLayouts(machineId, records);
  if (assignmentRecords.length === 0) return;
  const assignments = loadProjectGroupAssignments();
  const seenAssignments = loadSeen("seenAssignments", machineId);
  const groupIds = new Set(loadProjectGroups().map((group) => group.id));
  const waiting = { ...hostFilings?.waiting };
  let nowWaiting = false;
  for (const record of assignmentRecords) {
    const pathKeyValue = localPathKeyForProjectId(record.id);
    const value = record.value as SyncAssignmentValue | null;
    if (
      pathKeyValue &&
      hostFilings &&
      choices[pathKeyValue] !== hostFilings.choices[pathKeyValue] &&
      // A choice of a group that this batch removed no longer exists, so it cannot be sent.
      assignments[pathKeyValue] === previous[pathKeyValue]
    )
      continue;
    if (!pathKeyValue || (value?.groupId && !groupIds.has(value.groupId))) {
      // This machine does not hold the new filing, so it must not later read as removed here.
      seenAssignments.delete(record.id);
      const groupId = pathKeyValue && assignments[pathKeyValue];
      // A group this Host deleted never arrives, so nothing waits for it.
      const deleted =
        value != null &&
        (groupRecords.some((group) => group.id === value.groupId && !group.value) ||
          knownRecordValue(machineId, "group", value.groupId) === null);
      if (pathKeyValue && groupId && !deleted) {
        waiting[record.id] = { groupId, choice: choices[pathKeyValue] ?? 0 };
        nowWaiting = true;
      }
      continue;
    }
    if (value?.groupId) {
      assignments[pathKeyValue] = value.groupId;
      seenAssignments.add(record.id);
    } else {
      delete assignments[pathKeyValue];
      seenAssignments.delete(record.id);
    }
  }
  if (nowWaiting) saveHostFilings(machineId, { choices: hostFilings?.choices ?? choices, waiting });
  saveFilings(machineId, seenAssignments, assignments);
}
