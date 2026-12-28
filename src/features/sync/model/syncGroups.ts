import {
  automaticFilingKeys,
  loadProjectGroupAssignments,
  loadProjectGroups,
  normalizeProjectGroup,
  ownerFilingChoices,
  projectGroupIncludesWorkspaceRoot,
  projectGroupWorkspaceRoot,
  projectGroupsReadable,
  releaseProjectFiling,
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
  rememberDeletedGroups,
  syncStorageError,
} from "./syncProjects";
import { isLocationProjectId } from "./syncProjectId";
import { localMachineId } from "./syncMachineId";
import { mergeIdOrder } from "./syncOrder";
import {
  hasPulled,
  knownRecordIds,
  knownRecordValue,
  newestRecordValue,
  pendingLocalChange,
  queueLocalChange,
} from "./syncPeerState";
import {
  automaticCopies,
  captureSameFolders,
  ownLayoutId,
  placedElsewhere,
  withKnownElsewhere,
} from "./syncProtection";
import type {
  SyncAssignmentValue,
  SyncGroupOrderValue,
  SyncGroupValue,
  SyncRecord,
  SyncTable,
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
    if ([choices, waiting].every((part) => !!part && typeof part === "object"))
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
export function syncableGroup(
  group: SyncGroupValue & Pick<ProjectGroup, "syncedWorkspace" | "elsewhere">,
  projectIds?: Record<string, string>,
): SyncGroupValue {
  const {
    workspaceFile: _file,
    workspaceFolders: _folders,
    collapsed: _collapsed,
    syncedWorkspace: _syncedWorkspace,
    elsewhere: _elsewhere,
    ...rest
  } = group;
  if (projectIds && Array.isArray(group.memberOrder)) {
    rest.memberOrder = group.memberOrder.map((key) =>
      typeof projectIds[key] === "string" ? projectIds[key] : key,
    );
  }
  return rest;
}

/** What this build keeps of a group record. The per-machine fields count as its own: it drops them. */
function readGroup(value: unknown): object {
  const { workspaceFile, workspaceFolders, collapsed } = value as SyncGroupValue;
  const kept = normalizeProjectGroup(value);
  return { ...(kept && syncableGroup(kept)), workspaceFile, workspaceFolders, collapsed };
}

/**
 * Desktops may independently link the same group to different folders. The first published layout
 * serves other desktops; every other one publishes its link under an id of its own, so that all of
 * them know every root. A desktop changes and removes only the records it published itself.
 */
function captureWorkspaceLayout(
  machineId: string,
  group: ProjectGroup,
  projectIds: Record<string, string>,
): void {
  const queue = (id: string, value: SyncWorkspaceLayoutValue | null) =>
    queueLocalChange(machineId, "workspaceLayout", id, value);
  const ownId = ownLayoutId(group.id);
  const known = knownRecordValue(machineId, "workspaceLayout", group.id) as
    | SyncWorkspaceLayoutValue
    | null
    | undefined;
  if (group.workspaceFile) {
    const root = projectGroupWorkspaceRoot(group);
    const rootProjectId = root && projectIds[pathKey(root)];
    if (!rootProjectId) return;
    const link: SyncWorkspaceLayoutValue = {
      rootProjectId,
      includesRoot: projectGroupIncludesWorkspaceRoot(group),
      sourceMachineId: localMachineId(),
    };
    if (placedElsewhere(known)) {
      queue(ownId, { ...link, groupId: group.id });
      return;
    }
    queue(group.id, link);
    // The Host may still refuse it for another computer's: until then the other record says it.
    if (known?.rootProjectId !== rootProjectId) return;
  } else {
    const workspace = group.syncedWorkspace;
    if (workspace === null && !placedElsewhere(known)) queue(group.id, null);
    // Passed on to a Host that never had this workspace.
    else if (workspace && known === undefined)
      queue(group.id, {
        rootProjectId: workspace.rootProjectId,
        includesRoot: workspace.includesRoot,
        ...(workspace.sourceMachineId ? { sourceMachineId: workspace.sourceMachineId } : {}),
      });
  }
  if (newestRecordValue(machineId, "workspaceLayout", ownId) != null) queue(ownId, null);
}

/** Removes this computer's own links of groups that are gone. */
function retireOwnLayouts(machineId: string, localGroupIds: ReadonlySet<string>): void {
  const suffix = ownLayoutId("");
  for (const id of knownRecordIds(machineId, "workspaceLayout"))
    if (id.endsWith(suffix) && !localGroupIds.has(id.slice(0, -suffix.length)))
      queueLocalChange(machineId, "workspaceLayout", id, null);
}

/**
 * Resolve layout references after a pull or after projects become available on the rail. With
 * `withElsewhere`, also keeps on the groups what else protects their projects
 * (`withKnownElsewhere`), in one write: a root that is replaced stays protected throughout.
 */
function applyWorkspaceLayouts(
  machineId: string,
  records: readonly SyncRecord[],
  withElsewhere: boolean,
): void {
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
    const projectId = projectIds[pathKey(path)] ?? projectIdForPath(path);
    if (projectId) paths.set(projectId, path);
  }
  const stored = loadProjectGroups();
  const linked = stored.map((group) => {
    const current = group.syncedWorkspace;
    // A locally recorded unlink or edit stays pending until its operation is applied.
    const value = (
      incoming.has(group.id)
        ? incoming.get(group.id)
        : current === undefined
          ? knownRecordValue(machineId, "workspaceLayout", group.id)
          : current
    ) as SyncWorkspaceLayoutValue | null | undefined;
    if (group.workspaceFile) {
      // The local link decides here. Another computer's root is kept only to lock it as well.
      if (!placedElsewhere(value)) {
        if (!current) return group;
        const { syncedWorkspace: _released, ...own } = group;
        return own;
      }
    }
    if (value === null) {
      return current === null ? group : { ...group, syncedWorkspace: null };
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
    return {
      ...group,
      syncedWorkspace: { rootProjectId, includesRoot, sourceMachineId, path, parentId },
    };
  });
  const groups = withElsewhere ? withKnownElsewhere(machineId, linked, records) : linked;
  const changed = groups.some((group, index) => group !== stored[index]);
  if (changed && !saveProjectGroups(groups)) throw syncStorageError();
}

/** Queues every local group, and every assignment this machine can resolve
 * to a project sync id (`pathToProjectId`, from Task 7's id cache; an
 * assignment whose path has no id yet is simply skipped this cycle).
 * `withFilings` is false just before records are applied: a filing the owner
 * changed since the last capture is recognized by `applyRemoteGroupRecords`
 * and must win over the record, which a queued one based on it would not. */
export function captureLocalGroupChanges(
  machineId: string,
  pathToProjectId: Record<string, string> = {},
  supportsWorkspaceLayout = true,
  withFilings = true,
): void {
  // A store that cannot be read says nothing about what the owner deleted: queue no tombstones.
  if (!projectGroupsReadable()) return;
  applyWorkspaceLayouts(machineId, [], false);
  const localGroups = loadProjectGroups();
  const seen = loadSeen("seenGroups", machineId);
  const localIds = new Set(localGroups.map((group) => group.id));
  for (const group of localGroups) {
    queueLocalChange(
      machineId,
      "group",
      group.id,
      syncableGroup(group, supportsWorkspaceLayout ? pathToProjectId : undefined),
      false,
      readGroup,
    );
    if (supportsWorkspaceLayout) captureWorkspaceLayout(machineId, group, pathToProjectId);
    seen.add(group.id);
  }
  for (const id of seen) {
    if (!localIds.has(id) && isSentOrQueued(machineId, "group", id)) {
      queueLocalChange(machineId, "group", id, null);
      const layout = knownRecordValue(machineId, "workspaceLayout", id) as
        | SyncWorkspaceLayoutValue
        | null
        | undefined;
      if (supportsWorkspaceLayout && layout && !placedElsewhere(layout))
        queueLocalChange(machineId, "workspaceLayout", id, null);
    }
  }
  if (supportsWorkspaceLayout) {
    retireOwnLayouts(machineId, localIds);
    captureSameFolders(machineId);
  }
  saveSeen("seenGroups", machineId, seen);
  rememberDeletedGroups((id) => seen.has(id) || knownRecordValue(machineId, "group", id) === null);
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
  if (withFilings) captureAssignments(machineId, pathToProjectId, localIds);
  applyWorkspaceLayouts(machineId, [], true);
}

/** Whether the Host holds the record, or may after an unsent change or one it never answered. */
function isSentOrQueued(machineId: string, table: SyncTable, id: string): boolean {
  return (
    knownRecordValue(machineId, table, id) != null ||
    !!pendingLocalChange(machineId, table, id)?.value
  );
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
  const last = loadHostFilings(machineId);
  const copyOf = new Map(automaticCopies().map(({ copyId, projectId }) => [copyId, projectId]));
  for (const [projectId, entry] of Object.entries(last?.waiting ?? {})) {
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
      const source = copyOf.get(projectId);
      // A copy that moved with its project here (`moveCopies`) moves on this Host as well, unless
      // somebody filed it there on its own.
      const moved =
        source !== undefined &&
        (!!queued || hostValue?.groupId === hostFiling(machineId, source, localGroupIds)?.groupId);
      if (hostValue && hostValue.groupId !== groupId && !moved) {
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
  for (const [pathKeyValue, projectId] of Object.entries(pathToProjectId)) {
    if (assigned.has(projectId) || !isSentOrQueued(machineId, "assignment", projectId)) continue;
    if (seen.has(projectId)) {
      // Assigned here before and no longer: a deliberate local removal.
      queueLocalChange(machineId, "assignment", projectId, null);
      seen.delete(projectId);
      continue;
    }
    // Never assigned here: the host's assignment arrived before this machine
    // had the folder, so take it over instead of deleting it. A removal the Host does not have
    // yet is the owner's.
    const hostValue = newestRecordValue(machineId, "assignment", projectId) as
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

/**
 * Files the copies of the projects in `records` (see `automaticCopies`) where those moved, and
 * returns their path keys. One that the owner, or somebody on another computer, filed on its own
 * stays there.
 */
function moveCopies(
  machineId: string,
  records: readonly SyncRecord[],
  copies: ReturnType<typeof automaticCopies>,
  assignments: Record<string, string>,
  seen: Set<string>,
  groupIds: ReadonlySet<string>,
): string[] {
  const incoming = new Map(
    records.map(({ id, value }) => [id, value as SyncAssignmentValue | null]),
  );
  const groupOf = (id: string) =>
    (knownRecordValue(machineId, "assignment", id) as SyncAssignmentValue | null | undefined)
      ?.groupId;
  const kept: string[] = [];
  for (const { projectId, copyId, key } of copies) {
    const value = incoming.get(projectId);
    if (value === undefined || (value && !groupIds.has(value.groupId))) continue;
    const before = groupOf(projectId);
    const groupId = value?.groupId;
    if (!incoming.has(copyId)) {
      if (assignments[key] !== groupId && assignments[key] !== before) continue;
      if ((groupOf(copyId) ?? before) !== before) continue;
      queueLocalChange(
        machineId,
        "assignment",
        copyId,
        value && { ...value, projectId: copyId },
        true,
      );
      if (groupId) assignments[key] = groupId;
      else {
        delete assignments[key];
        seen.delete(copyId);
      }
    }
    if (groupId && assignments[key] === groupId) kept.push(key);
  }
  return kept;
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
  const last = assignmentRecords.length > 0 ? loadHostFilings(machineId) : undefined;
  const copies = assignmentRecords.length > 0 ? automaticCopies() : [];
  if (groupRecords.length > 0) {
    let groups = loadProjectGroups();
    const seen = loadSeen("seenGroups", machineId);
    for (const record of groupRecords) {
      const value = record.value as SyncGroupValue | null;
      const index = groups.findIndex((group) => group.id === record.id);
      if (!value) {
        if (index >= 0) groups = groups.filter((_, i) => i !== index);
      } else if (index >= 0) {
        const { workspaceFile, workspaceFolders, syncedWorkspace, elsewhere, collapsed } =
          groups[index];
        const merged: ProjectGroup = {
          ...syncableGroup(value),
          collapsed,
          syncedWorkspace,
          ...(elsewhere && { elsewhere }),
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
    const deleted = new Set(groupRecords.filter(({ value }) => !value).map(({ id }) => id));
    rememberDeletedGroups((id) => deleted.has(id));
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
    records.some(({ table }) => table === "workspaceLayout" || table === "projectPath")
  )
    applyWorkspaceLayouts(machineId, records, true);
  if (assignmentRecords.length === 0) return;
  const assignments = loadProjectGroupAssignments();
  const seenAssignments = loadSeen("seenAssignments", machineId);
  const groupIds = new Set(loadProjectGroups().map((group) => group.id));
  const waiting = { ...last?.waiting };
  let nowWaiting = false;
  for (const record of assignmentRecords) {
    const pathKeyValue = localPathKeyForProjectId(record.id);
    const value = record.value as SyncAssignmentValue | null;
    if (
      pathKeyValue &&
      last &&
      choices[pathKeyValue] !== last.choices[pathKeyValue] &&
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
  if (nowWaiting)
    saveHostFilings(machineId, {
      choices: last?.choices ?? choices,
      waiting,
    });
  const moved = moveCopies(
    machineId,
    assignmentRecords,
    copies,
    assignments,
    seenAssignments,
    groupIds,
  );
  saveFilings(machineId, seenAssignments, assignments);
  // They keep following their project.
  for (const key of moved) releaseProjectFiling(key);
}
