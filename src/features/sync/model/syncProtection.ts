import {
  folderKeys,
  protectionOf,
  type Protection,
  type ProtectionFacts,
} from "../../group-lock/public/protection";
import {
  automaticFilingKeys,
  loadProjectGroupAssignments,
  projectGroupWorkspaceRoot,
  type ProjectGroup,
} from "../../projects/public/projectGroups";
import { formerProjectPaths } from "../../projects/public/recents";
import { pathKey } from "../../../shared/lib/paths";
import { localMachineId } from "./syncMachineId";
import { sameValue } from "./syncMerge";
import { knownRecordTables, queueLocalChange, takeOutbox } from "./syncPeerState";
import {
  projectIdForPath,
  railKeyLookup,
  syncedProjectGroupId,
  syncStorageError,
} from "./syncProjects";
import { isLocationProjectId, sameFolderId } from "./syncProjectId";
import type { SyncSameFolderValue, SyncTable } from "./syncProtocol";

/**
 * What the records of a Host say about protection, for the one function that decides it
 * (`protectionOf`), and what of it this computer keeps on its own groups (`ProjectGroup.elsewhere`).
 */

type Fields = Record<string, unknown>;

/** Records by table and id: what a Host holds, or will hold. */
export type RecordView = {
  ids: (table: SyncTable) => Iterable<string>;
  value: (table: SyncTable, id: string) => Fields | null | undefined;
};

export type ChangedRecord = { table: SyncTable; id: string; value: unknown };

/** What the Host is known to hold. */
export function knownRecords(machineId: string): RecordView {
  const tables = knownRecordTables(machineId);
  return {
    ids: (table) => tables.get(table)?.keys() ?? [],
    value: (table, id) => tables.get(table)?.get(id) as Fields | null | undefined,
  };
}

/** `view` after `changes`; a later one of a record replaces an earlier one. */
export function withRecords(view: RecordView, changes: readonly ChangedRecord[]): RecordView {
  if (changes.length === 0) return view;
  const changed = new Map(changes.map((item) => [`${item.table}:${item.id}`, item]));
  const changedIds = (table: SyncTable) =>
    [...changed.values()].flatMap((item) => (item.table === table ? [item.id] : []));
  return {
    ids: (table) => new Set([...view.ids(table), ...changedIds(table)]),
    value: (table, id) => {
      const change = changed.get(`${table}:${id}`);
      return change ? (change.value as Fields | null) : view.value(table, id);
    },
  };
}

/** What the Host holds once the unsent changes arrive, and then `incoming`. */
export function newestRecords(
  machineId: string,
  incoming: readonly ChangedRecord[] = [],
): RecordView {
  return withRecords(knownRecords(machineId), [...takeOutbox(machineId), ...incoming]);
}

type SameFolder = Omit<SyncSameFolderValue, "sourceMachineId">;

const pairsOf = (links: readonly SameFolder[]) =>
  links.map(({ projectId, sameAs }) => [projectId, sameAs] as const);

/** Every computer's links to workspace folders, and the names that mean the same folder. */
function readLayouts(view: RecordView): { roots: [string, string][]; sameFolder: SameFolder[] } {
  const roots: [string, string][] = [];
  const sameFolder: SameFolder[] = [];
  for (const id of view.ids("workspaceLayout")) {
    const value = view.value("workspaceLayout", id) ?? {};
    const { rootProjectId, groupId, projectId, sameAs, derivedId } = value;
    if (typeof projectId === "string" && typeof sameAs === "string")
      sameFolder.push({ projectId, sameAs, ...(typeof derivedId === "string" && { derivedId }) });
    else if (typeof rootProjectId === "string" && isLocationProjectId(rootProjectId))
      roots.push([typeof groupId === "string" ? groupId : id, rootProjectId]);
  }
  return { roots, sameFolder };
}

/** Projects whose own filing is a copy or a leftover: another name of the folder has the real one. */
export const derivedIds = (view: RecordView): Set<unknown> =>
  new Set(readLayouts(view).sameFolder.map((link) => link.derivedId));

/** The facts about protection in these records; projects go by their ids. */
function recordFacts(view: RecordView): ProtectionFacts {
  const { roots, sameFolder } = readLayouts(view);
  const derived = derivedIds(view);
  const hasPassword = !!view.value("lock", "lock")?.record;
  const own = new Set<string>();
  for (const id of view.ids("group")) {
    const group = view.value("group", id);
    if (!group) continue;
    if ((hasPassword && group.lockable === true) || view.value("hiddenGroup", id)?.hidden === true)
      own.add(id);
  }
  const filings: [string, string][] = [];
  for (const id of view.ids("assignment")) {
    const groupId = view.value("assignment", id)?.groupId;
    if (typeof groupId === "string" && !derived.has(id)) filings.push([id, groupId]);
  }
  return { own, roots, filings, sameFolder: pairsOf(sameFolder) };
}

export const recordProtection = (view: RecordView): Protection => protectionOf(recordFacts(view));

/** The id under which this computer keeps its link of a workspace that another one placed first. */
export const ownLayoutId = (groupId: string): string => `${groupId}@${localMachineId()}`;

/** Whether a workspace's place on the Host is a folder that another computer published. */
export function placedElsewhere(layout: { sourceMachineId?: unknown } | null | undefined): boolean {
  return !!layout?.sourceMachineId && layout.sourceMachineId !== localMachineId();
}

// ---- names this computer learned ---------------------------------------------

const SAME_FOLDERS_KEY = "bycoda.sync.sameFolders.v1";

/** Announced project id to the rail path under which its machine opened the folder. */
function loadOpenedAs(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAME_FOLDERS_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/** Remembers under which path the machine opened a project, before that row can show. */
export function rememberOpenedAs(projectId: string, path: string): void {
  const known = loadOpenedAs();
  const same = projectIdForPath(path) === projectId;
  if (same ? !(projectId in known) : known[projectId] === path) return;
  const { [projectId]: _previous, ...rest } = known;
  try {
    localStorage.setItem(
      SAME_FOLDERS_KEY,
      JSON.stringify(same ? rest : { ...rest, [projectId]: path }),
    );
  } catch {
    // Without its other name the row would show without what protects it.
    throw syncStorageError();
  }
}

/** The rows here that sync opened under another path and filed like the announced `projectId`. */
export function automaticCopies(): { projectId: string; copyId: string; key: string }[] {
  const automatic = automaticFilingKeys(loadProjectGroupAssignments());
  return Object.entries(loadOpenedAs()).flatMap(([projectId, path]) => {
    const copyId = projectIdForPath(path);
    const key = pathKey(path);
    return copyId && copyId !== projectId && automatic.has(key) ? [{ projectId, copyId, key }] : [];
  });
}

/** The names of one folder that this computer knows of itself: other paths to it and renames. */
function sameFoldersHere(): SameFolder[] {
  const copies = new Set(automaticCopies().map(({ copyId }) => copyId));
  const opened = Object.entries(loadOpenedAs()).flatMap(([projectId, path]) => {
    const sameAs = projectIdForPath(path);
    if (!sameAs || sameAs === projectId) return [];
    // The announced project's own filing is what counts for a copy.
    return [{ projectId, sameAs, ...(copies.has(sameAs) && { derivedId: sameAs }) }];
  });
  const renamed = Object.entries(formerProjectPaths()).flatMap(([from, to]) => {
    const projectId = projectIdForPath(from);
    const sameAs = projectIdForPath(to);
    return projectId && sameAs && projectId !== sameAs
      ? [{ projectId, sameAs, derivedId: projectId }]
      : [];
  });
  return [...opened, ...renamed];
}

/** Tells the other computers which names mean one folder, and takes back what no longer holds. */
export function captureSameFolders(machineId: string): void {
  const sourceMachineId = localMachineId();
  const here = new Set<string>();
  for (const link of sameFoldersHere()) {
    const id = sameFolderId(sourceMachineId, link.projectId, link.sameAs);
    here.add(id);
    queueLocalChange(machineId, "workspaceLayout", id, { ...link, sourceMachineId });
  }
  const view = newestRecords(machineId);
  for (const id of view.ids("workspaceLayout")) {
    const value = view.value("workspaceLayout", id);
    if (value?.sameAs && value.sourceMachineId === sourceMachineId && !here.has(id))
      queueLocalChange(machineId, "workspaceLayout", id, null);
  }
}

// ---- what this computer keeps about its own groups ---------------------------

/** Known from no machine in particular, until the next capture reads it from the records. */
const NEW_NAME = "";

type KnownElsewhere = NonNullable<ProjectGroup["elsewhere"]>[string];
type Known = { [Field in keyof KnownElsewhere]: Set<string> };

const listed = ({ roots, members, parents }: Known) => ({
  roots: [...roots].sort(),
  members: [...members].sort(),
  parents: [...parents].sort(),
});

/** `entry`, known from another machine, with the names that this computer learned since. */
function withNames(entry: KnownElsewhere, sameFolder: readonly [string, string][]): KnownElsewhere {
  const add = (keys: string[]) => [
    ...new Set([
      ...keys,
      ...sameFolder.flatMap(([a, b]) => (keys.includes(a) ? [b] : keys.includes(b) ? [a] : [])),
    ]),
  ];
  return { ...entry, roots: add(entry.roots), members: add(entry.members) };
}

/**
 * The groups with what `machineId`'s records say about them beyond this computer's own link and
 * filings: roots on other computers, other names of a folder, and the groups those are filed in.
 */
export function withKnownElsewhere(
  machineId: string,
  groups: ProjectGroup[],
  incoming: readonly ChangedRecord[] = [],
): ProjectGroup[] {
  const view = newestRecords(machineId, incoming);
  const { roots, sameFolder: published } = readLayouts(view);
  const learned = sameFoldersHere();
  const sameFolder = [...published, ...learned];
  const folderOf = folderKeys(pairsOf(sameFolder));
  const namesOf = new Map<string, Set<string>>();
  for (const id of pairsOf(sameFolder).flat())
    namesOf.set(folderOf(id), (namesOf.get(folderOf(id)) ?? new Set()).add(id));
  const derived = new Set(sameFolder.map((link) => link.derivedId));

  const railKey = railKeyLookup();
  const keysOf = (ids: Iterable<string>) => [...ids].flatMap((id) => railKey(id) ?? []);
  const learnedKeys = pairsOf(learned).flatMap(([id, sameAs]): [string, string][] => {
    const [a, b] = [railKey(id), railKey(sameAs)];
    return a && b ? [[a, b]] : [];
  });
  const assignments = loadProjectGroupAssignments(groups);
  const arriving = new Set(
    incoming.filter((item) => item.table === "assignment").map((item) => item.id),
  );
  const filedHere = (id: string): string | undefined =>
    arriving.has(id) ? undefined : assignments[railKey(id) ?? ""];
  const filedIn = (id: string): string | undefined => {
    if (derived.has(id)) return undefined;
    const groupId = filedHere(id) ?? view.value("assignment", id)?.groupId;
    return typeof groupId === "string" ? groupId : undefined;
  };

  const known = new Map<string, Known>(
    groups.map((group) => [group.id, { roots: new Set(), members: new Set(), parents: new Set() }]),
  );
  const rootedIn = new Map<string, Set<string>>();
  for (const [groupId, id] of roots)
    rootedIn.set(folderOf(id), (rootedIn.get(folderOf(id)) ?? new Set()).add(groupId));
  for (const [folder, groupIds] of rootedIn) {
    const names = namesOf.get(folder) ?? new Set([folder]);
    const keys = keysOf(names);
    // The filing of a root in this rail is read when it counts, so it is not repeated here.
    const parents = [...names].flatMap((id) => (filedHere(id) ? [] : (filedIn(id) ?? [])));
    for (const groupId of groupIds) {
      keys.forEach((key) => known.get(groupId)?.roots.add(key));
      for (const id of parents) if (id !== groupId) known.get(groupId)?.parents.add(id);
    }
  }
  for (const names of namesOf.values())
    for (const id of names) {
      const holder = known.get(filedIn(id) ?? "");
      if (holder) keysOf(names).forEach((key) => holder.members.add(key));
    }

  return groups.map((group) => {
    const entry = known.get(group.id)!;
    const link = group.workspaceFile && projectGroupWorkspaceRoot(group);
    for (const path of [link, group.syncedWorkspace?.path])
      if (path) entry.roots.delete(pathKey(path));
    const { [machineId]: _old, [NEW_NAME]: _new, ...others } = group.elsewhere ?? {};
    const rest = Object.fromEntries(
      Object.entries(others).map(([id, known]) => [id, withNames(known, learnedKeys)]),
    );
    const elsewhere =
      entry.roots.size + entry.members.size + entry.parents.size > 0
        ? { ...rest, [machineId]: listed(entry) }
        : rest;
    if (sameValue(elsewhere, group.elsewhere ?? {})) return group;
    const { elsewhere: _elsewhere, ...own } = group;
    return Object.keys(elsewhere).length > 0 ? { ...own, elsewhere } : own;
  });
}

/** The groups once `path` is known as another name of the project, before it can show there. */
export function withOpenedAs(
  groups: ProjectGroup[],
  projectId: string,
  path: string,
): ProjectGroup[] {
  const announced = railKeyLookup()(projectId);
  const key = pathKey(path);
  if (!announced || announced === key) return groups;
  const holderId = syncedProjectGroupId(projectId);
  return groups.map((group) => {
    const known = Object.values(group.elsewhere ?? {});
    const root =
      group.syncedWorkspace?.rootProjectId === projectId ||
      known.some((entry) => entry.roots.includes(announced));
    const member =
      group.id === holderId || known.some((entry) => entry.members.includes(announced));
    if (!root && !member) return group;
    const { roots = [], members = [], parents = [] } = group.elsewhere?.[NEW_NAME] ?? {};
    const entry = {
      roots: root ? [...new Set([...roots, key])] : roots,
      members: member ? [...new Set([...members, key])] : members,
      parents,
    };
    return { ...group, elsewhere: { ...group.elsewhere, [NEW_NAME]: entry } };
  });
}
