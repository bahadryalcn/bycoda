import { useSyncExternalStore } from "react";
import { withRoomPrivacyMutation } from "../../group-lock/model/roomPrivacyProjection";
import type { t } from "../../../shared/i18n";
import { pathKey } from "../../../shared/lib/paths";
import { openRemoteProject, parseRemotePath } from "../../connections/model/remoteProjects";
import {
  fileAutomatically,
  loadProjectGroups,
  saveProjectGroups,
} from "../../projects/public/projectGroups";
import { autoNameOnConflict } from "../../projects/model/projectNames";
import {
  isLocalProject,
  loadArchivedProjects,
  loadRecents,
  normalizeProjectPath,
  notifyProjectPathsChanged,
  rememberImportedProjects,
} from "../../projects/model/recents";
import { MAX_STAT_FILES, resolveProjectLocation, type FileMtime } from "../../../platform/tauri/fs";
import { dismissProjectIds, markAutoAdded, persistDismissed } from "./syncAutoAdded";
import { knownRecordValue } from "./syncPeerState";
import { rememberOpenedAs, withOpenedAs } from "./syncProtection";
import {
  locallyAdoptableProjects,
  projectIdForPath,
  remoteOnlyProjects,
  setKnownHostEnvironments,
  syncedProject,
  syncedProjectGroupId,
  syncStorageError,
  waitsForGroup,
  type RemoteOnlyProject,
} from "./syncProjects";

/** A machine saved on this desktop whose host can open folders for it. */
export type RemoteOpenTarget = {
  environmentId: string;
  name: string;
  statFolders?: (paths: string[]) => Promise<FileMtime[]>;
  /** `userInitiated` requests may bring a dropped connection back up. */
  request: (method: string, params: unknown, userInitiated: boolean) => Promise<unknown>;
};

let openTargets: readonly RemoteOpenTarget[] = [];
const openTargetListeners = new Set<() => void>();

/** Subscribes to every replacement of the open targets. */
export function subscribeRemoteOpenTargets(listener: () => void): () => void {
  openTargetListeners.add(listener);
  return () => {
    openTargetListeners.delete(listener);
  };
}

/** The machines synced projects may be opened on; the same array until they are replaced. */
export function remoteOpenTargetsSnapshot(): readonly RemoteOpenTarget[] {
  return openTargets;
}

/** The machines synced projects may be opened on, re-rendering when they are replaced. */
export function useRemoteOpenTargets(): readonly RemoteOpenTarget[] {
  return useSyncExternalStore(
    subscribeRemoteOpenTargets,
    remoteOpenTargetsSnapshot,
    remoteOpenTargetsSnapshot,
  );
}

/** Replaces the machines synced projects may be opened on; announces a change
 * so the rail re-reads which placeholders can be opened remotely. */
export function setRemoteOpenTargets(targets: readonly RemoteOpenTarget[]): void {
  const signature = (list: readonly RemoteOpenTarget[]) =>
    list.map((target) => `${target.environmentId}\n${target.name}`).join("\n\n");
  const changed = signature(targets) !== signature(openTargets);
  openTargets = targets;
  setKnownHostEnvironments(targets.map((target) => target.environmentId));
  openTargetListeners.forEach((listener) => listener());
  if (changed) notifyProjectPathsChanged();
}

export type RemoteOpenMatch = { target: RemoteOpenTarget; path: string };

/** The connected machine that holds a project this desktop lacks, if any. */
export function remoteOpenMatch(
  project: RemoteOnlyProject,
  targets: readonly RemoteOpenTarget[] = openTargets,
): RemoteOpenMatch | undefined {
  return remoteOpenMatchIn(project, targets);
}

/** `remoteOpenMatch` over explicit targets (from `useRemoteOpenTargets`), reading no module state. */
export function remoteOpenMatchIn(
  project: RemoteOnlyProject,
  targets: readonly RemoteOpenTarget[],
): RemoteOpenMatch | undefined {
  if (!project.hostEnvironmentId) return undefined;
  const target = targets.find((entry) => entry.environmentId === project.hostEnvironmentId);
  return target ? { target, path: project.path } : undefined;
}

/** Tooltip for a project that is only on another machine; `translate` is the caller's `useT()`. */
export function remoteOnlyProjectHint(
  project: RemoteOnlyProject,
  match: RemoteOpenMatch | undefined,
  translate: typeof t,
): string {
  if (match)
    return translate("{p0} on {p1}. Click to open it there.", {
      p0: match.path,
      p1: match.target.name,
    });
  return translate(
    "{p0} is on a machine that is not connected to this one. Add that machine under Settings → Devices & sharing to open it.",
    { p0: project.path },
  );
}

const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

/** How long to leave a project alone after its nth consecutive failed open. */
export function autoAddRetryDelayMs(failures: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));
}

const retries = new Map<string, { failures: number; nextAt: number }>();
/** Projects whose machine answered that the folder is gone; asked again only after a restart. */
const missing = new Set<string>();

/** The host refused the open because the folder does not exist there (the machine itself
 * answered); the wording is the host's `PROJECT_FOLDER_MISSING` refusal, which the native
 * layer forwards as text. */
export function folderMissingOnHost(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /project folder not found/i.test(message);
}

const addedListeners = new Set<() => void>();

/** Fires after sync put a remote project on the rail (recents changed in storage). */
export function subscribeSyncedProjectsAdded(listener: () => void): () => void {
  addedListeners.add(listener);
  return () => void addedListeners.delete(listener);
}

function onRail(key: string): boolean {
  const wanted = pathKey(key);
  return [...loadRecents(), ...loadArchivedProjects()].some(
    (item) => pathKey(item.path) === wanted,
  );
}

/**
 * Puts a synced project on the rail, after filing it in the group its Host last reported. A
 * project shown first would be visible, without its group's lock and tag, until the next capture.
 * The root of a synced workspace, and another path that the machine has for the folder, are made
 * known as such for the same reason; the latter also for a row that is there already.
 * The filing is automatic, so the Host's wins. The group is read here, not when the project was
 * offered: it can change while the folder opens.
 */
async function addSyncedProject(
  projectId: string,
  path: string,
  current: () => boolean,
  userInitiated = false,
): Promise<void> {
  await withRoomPrivacyMutation(() => {
    requireCurrent(current);
    rememberOpenedAs(projectId, path);
    const known = loadProjectGroups();
    const named = withOpenedAs(known, projectId, path);
    if (named.some((group, index) => group !== known[index]) && !saveProjectGroups(named))
      throw syncStorageError();
    if (!onRail(path)) {
      const ownId = projectIdForPath(path);
      // The group may have left while the folder opened: a later cycle offers the project again.
      if (!userInitiated && (waitsForGroup(projectId) || (ownId && waitsForGroup(ownId)))) return;
      const groups = loadProjectGroups();
      const rooted = groups.filter((group) => group.syncedWorkspace?.rootProjectId === projectId);
      // Under another path than the Host's, a root is not found by its workspace: it is filed in it.
      const renamedRootOf = ownId === projectId ? undefined : rooted[0]?.id;
      const groupId =
        (ownId && syncedProjectGroupId(ownId)) ?? syncedProjectGroupId(projectId) ?? renamedRootOf;
      if (
        groupId &&
        groups.some((group) => group.id === groupId) &&
        !fileAutomatically(groupId, [path])
      )
        throw syncStorageError();
      // After the filing, which leaves the root of a workspace alone.
      if (ownId === projectId && rooted.length > 0) {
        const placed = groups.map((group) =>
          group.syncedWorkspace && rooted.includes(group)
            ? { ...group, syncedWorkspace: { ...group.syncedWorkspace, path } }
            : group,
        );
        if (!saveProjectGroups(placed)) throw syncStorageError();
      }
    }
    rememberImportedProjects([{ path, lastUsedAt: Date.now() }]);
  });
}

async function addRemotely(
  projectId: string,
  match: RemoteOpenMatch,
  userInitiated: boolean,
  current: () => boolean = () => true,
): Promise<string> {
  requireCurrent(current);
  const remote = await openRemoteProject(
    async (method, params) => {
      const result = await match.target.request(method, params, userInitiated);
      requireCurrent(current);
      return result;
    },
    match.target.environmentId,
    match.path,
  );
  // Appended, not opened: a background add must not reshuffle the rail or steal focus.
  requireCurrent(current);
  await addSyncedProject(projectId, remote.key, current, userInitiated);
  requireCurrent(current);
  if (!onRail(remote.key)) throw new Error("The project rail is full");
  // The host names the folder by another path (a symlink, say): the project
  // is on the rail under that location, so the announced one is not offered again.
  if (projectIdForPath(remote.key) !== projectId) dismissProjectIds([projectId]);
  markAutoAdded(projectId, remote.key);
  retries.delete(projectId);
  missing.delete(projectId);
  return remote.key;
}

function announce(): void {
  notifyProjectPathsChanged();
  for (const listener of [...addedListeners]) listener();
}

function requireCurrent(current: () => boolean): void {
  if (!current()) throw new Error("SYNC_STOPPED");
}

/** Synced paths can outlive their folders. Only a definite negative on the owning
 * machine may skip an open. Unsupported and restricted probes prove nothing. */
async function checkSyncedFolders(
  projects: RemoteOnlyProject[],
  now: number,
  current: () => boolean,
) {
  const groups = new Map<RemoteOpenTarget, RemoteOnlyProject[]>();
  for (const project of projects) {
    const target = remoteOpenMatch(project)?.target;
    if (
      !target?.statFolders ||
      missing.has(project.projectId) ||
      now < (retries.get(project.projectId)?.nextAt ?? -Infinity)
    )
      continue;
    const group = groups.get(target);
    if (group) group.push(project);
    else groups.set(target, [project]);
  }
  for (const [target, group] of groups) {
    for (let i = 0; i < group.length; i += MAX_STAT_FILES) {
      requireCurrent(current);
      const batch = group.slice(i, i + MAX_STAT_FILES);
      const entries = await target.statFolders!(batch.map((project) => project.path)).catch(
        () => undefined,
      );
      requireCurrent(current);
      if (!Array.isArray(entries)) break;
      for (const project of batch) {
        const entry = entries.find((item) => item?.path === project.path);
        if (entry?.isDir === false && entry.mtimeMs === null && !entry.unverified)
          missing.add(project.projectId);
      }
    }
  }
}

/** Puts every synced project that is only on a connected machine on the rail
 * as a remote project. Each project is added at most once: one the user later
 * removes is remembered as dismissed. A machine that cannot be reached is
 * retried on later calls, with a growing delay. Returns the added rail keys. */
export async function autoAddRemoteProjects(
  now: number = Date.now(),
  current: () => boolean = () => true,
): Promise<string[]> {
  requireCurrent(current);
  persistDismissed();
  if (openTargets.length === 0) return [];
  const projects = remoteOnlyProjects();
  if (openTargets.some((target) => target.statFolders))
    await checkSyncedFolders(projects, now, current);
  const added: string[] = [];
  const failedTargets = new Set<string>();
  for (const project of projects) {
    requireCurrent(current);
    const match = remoteOpenMatch(project);
    if (!match || missing.has(project.projectId)) continue;
    const retry = retries.get(project.projectId);
    if (retry && now < retry.nextAt) continue;
    const fail = () => {
      const failures = (retry?.failures ?? 0) + 1;
      retries.set(project.projectId, { failures, nextAt: now + autoAddRetryDelayMs(failures) });
    };
    // An unreachable machine fails every project on it: ask it once per call
    // and back the rest off with it.
    if (failedTargets.has(match.target.environmentId)) {
      fail();
      continue;
    }
    try {
      added.push(await addRemotely(project.projectId, match, false, current));
    } catch (error) {
      requireCurrent(current);
      // A reachable machine without the folder: retrying cannot help, and the
      // machine's other projects are unaffected.
      if (folderMissingOnHost(error)) {
        missing.add(project.projectId);
        continue;
      }
      fail();
      failedTargets.add(match.target.environmentId);
    }
  }
  requireCurrent(current);
  if (added.length > 0) announce();
  return added;
}

async function folderExists(path: string): Promise<boolean> {
  try {
    return (await resolveProjectLocation(path)) !== null;
  } catch {
    // The check itself is unavailable: add the project rather than hide it.
    return true;
  }
}

/** Puts every synced project whose folder is on this machine, but which only
 * another desktop has opened (remotely, through this machine's host), on the
 * rail as a local project. Each project is added at most once: one the user
 * later removes is remembered as dismissed. Returns the added paths. */
export async function adoptLocalProjects(
  exists: (path: string) => Promise<boolean> = folderExists,
  current: () => boolean = () => true,
): Promise<string[]> {
  requireCurrent(current);
  persistDismissed();
  const added: string[] = [];
  for (const project of locallyAdoptableProjects()) {
    requireCurrent(current);
    const path = normalizeProjectPath(project.path);
    if (!isLocalProject(path) || !(await exists(path))) continue;
    requireCurrent(current);
    await addSyncedProject(project.projectId, path, current);
    requireCurrent(current);
    if (!onRail(path) || projectIdForPath(path) !== project.projectId) continue;
    markAutoAdded(project.projectId, path);
    added.push(path);
  }
  requireCurrent(current);
  if (added.length > 0) announce();
  return added;
}

/** A background add never asks for a name: a project whose name the rail
 * already shows gets a unique automatic one (`name (Machine name)` for a
 * project on another machine). Skipped when the project has a label here, or
 * the host holds one for it, which the next capture applies. */
export function nameAutoAddedProjects(machineId: string, paths: readonly string[]): void {
  for (const path of paths) {
    const projectId = projectIdForPath(path);
    const known = projectId ? knownRecordValue(machineId, "appearance", projectId) : undefined;
    const hostLabel = (known as { label?: unknown } | null | undefined)?.label;
    if (typeof hostLabel === "string" && hostLabel.trim()) continue;
    const remote = parseRemotePath(path);
    const machine = remote
      ? openTargets.find((target) => target.environmentId === remote.environmentId)
      : undefined;
    autoNameOnConflict(path, machine?.name);
  }
}

export type OpenSyncedProjectResult =
  | { status: "opened"; key: string }
  | { status: "failed"; error: unknown }
  | { status: "unavailable" };

/** The user clicked a project that is only on another machine: open it on
 * that machine when it is connected here. `unavailable` means no connected
 * machine has it, so there is nothing to open. */
export async function openSyncedProjectRemotely(
  projectId: string,
): Promise<OpenSyncedProjectResult> {
  const project = syncedProject(projectId);
  const match = project ? remoteOpenMatch(project) : undefined;
  if (!match) return { status: "unavailable" };
  try {
    const key = await addRemotely(projectId, match, true);
    announce();
    return { status: "opened", key };
  } catch (error) {
    return { status: "failed", error };
  }
}
