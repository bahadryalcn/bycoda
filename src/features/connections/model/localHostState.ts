import { isRemoteProjectPath, pathKey } from "../../../shared/lib/paths";
import type { HostProject, HostSessionSummary, RemoteMachine } from "./protocol";

/**
 * In-memory state of this computer's Host as the machine behind every local project: who it is,
 * which Host project each local folder maps to, and the Host's session summaries. Pure state with
 * no I/O, so the Host bundle can read session owners without the connection layer.
 */
export type LocalHostIdentity = { machineId: string; environmentId: string };

/** A Host session summary with the project it belongs to. */
export type LocalHostSessionRow = {
  summary: HostSessionSummary;
  projectId: string;
  /** The Host project folder; Host summaries may omit their own cwd. */
  cwd: string;
};

let identity: LocalHostIdentity | undefined;
let machine: RemoteMachine | undefined;
const projectsByKey = new Map<string, HostProject>();
const projectsById = new Map<string, HostProject>();
const rows = new Map<string, LocalHostSessionRow>();
let revision = 0;
const listeners = new Set<() => void>();

export function localHostChanged(): void {
  revision += 1;
  for (const listener of Array.from(listeners)) listener();
}

/** Moves whenever the identity, a project or a listed session changes. */
export function localHostRevision(): number {
  return revision;
}

export function subscribeLocalHost(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A local project folder: not a `remote://` path, not the projectless scope. */
export function isLocalProjectCwd(cwd: string | undefined): cwd is string {
  return !!cwd && cwd !== "~" && !isRemoteProjectPath(cwd);
}

export function localHostIdentity(): LocalHostIdentity | undefined {
  return identity;
}

export function localHostMachine(): RemoteMachine | undefined {
  return machine;
}

/** This computer's link was removed: forget it so the next request resolves a fresh one. */
export function clearLocalHostMachine(): void {
  machine = undefined;
  identity = undefined;
  localHostChanged();
}

export function setLocalHostMachine(found: RemoteMachine): LocalHostIdentity {
  machine = found;
  identity = { machineId: found.id, environmentId: found.environmentId };
  localHostChanged();
  return identity;
}

/** Same folder key the Host compares with: separators and Windows drive-path case ignored. */
export const localHostProjectKey = (cwd: string) => pathKey(cwd);

/**
 * The Host project already known for a local folder. A folder can be registered twice (older
 * spellings stay on purpose); the pick is the row the Host's `addProject` returns: the first
 * one in the order `projects.list` answers.
 */
export function localHostProject(cwd: string): HostProject | undefined {
  return projectsByKey.get(localHostProjectKey(cwd));
}

function sameProject(a: HostProject | undefined, b: HostProject): boolean {
  return !!a && a.id === b.id && a.cwd === b.cwd && a.name === b.name;
}

/** Records the Host's own answer for one folder (`projects.open`); true when it changed. */
export function setLocalHostProject(project: HostProject): boolean {
  const key = localHostProjectKey(project.cwd);
  const changed = !sameProject(projectsByKey.get(key), project);
  projectsByKey.set(key, project);
  if (!sameProject(projectsById.get(project.id), project)) projectsById.set(project.id, project);
  return changed;
}

/**
 * Replaces everything known about projects with one full `projects.list` answer. The first row
 * of a folder wins, so a refresh never flips the choice; a project the list no longer holds is
 * dropped. Every row stays known by id, because a session may live under a later row.
 */
export function replaceLocalHostProjects(list: readonly HostProject[]): boolean {
  const next = new Map<string, HostProject>();
  for (const project of list) {
    const key = localHostProjectKey(project.cwd);
    if (!next.has(key)) next.set(key, project);
  }
  let changed = next.size !== projectsByKey.size || list.length !== projectsById.size;
  for (const [key, project] of next)
    if (!sameProject(projectsByKey.get(key), project)) changed = true;
  for (const project of list)
    if (!sameProject(projectsById.get(project.id), project)) changed = true;
  projectsByKey.clear();
  for (const [key, project] of next) projectsByKey.set(key, project);
  projectsById.clear();
  for (const project of list) projectsById.set(project.id, project);
  return changed;
}

/** True when both ids are Host projects known here and name the same folder. */
export function sameLocalHostFolder(a: string, b: string): boolean {
  if (a === b) return true;
  const first = projectsById.get(a);
  const second = projectsById.get(b);
  return !!first && !!second && localHostProjectKey(first.cwd) === localHostProjectKey(second.cwd);
}

export function forgetLocalHostProject(cwd: string): void {
  const key = localHostProjectKey(cwd);
  const known = projectsByKey.get(key);
  projectsByKey.delete(key);
  if (known) projectsById.delete(known.id);
}

export function localHostSessionRows(): ReadonlyMap<string, LocalHostSessionRow> {
  return rows;
}

export function localHostSessionRow(sessionId: string): LocalHostSessionRow | undefined {
  return rows.get(sessionId);
}

/** Replaces one project's listed sessions; true when anything changed. */
export function setLocalHostProjectSessions(
  project: HostProject,
  list: readonly HostSessionSummary[],
): boolean {
  let dirty = false;
  const ids = new Set(list.map((summary) => summary.id));
  for (const [id, row] of rows)
    if (row.projectId === project.id && !ids.has(id)) {
      rows.delete(id);
      dirty = true;
    }
  for (const summary of list) {
    // A folder's list can include chats stored under another registered spelling.
    const owner = sameLocalHostFolder(project.id, summary.projectId)
      ? (projectsById.get(summary.projectId) ?? project)
      : project;
    rows.set(summary.id, { summary, projectId: owner.id, cwd: owner.cwd });
    dirty = true;
  }
  return dirty;
}

/** Drops the sessions of projects the Host no longer lists; true when anything was dropped. */
export function pruneLocalHostSessions(projectIds: ReadonlySet<string>): boolean {
  let dirty = false;
  for (const [id, row] of rows)
    if (!projectIds.has(row.projectId)) {
      rows.delete(id);
      dirty = true;
    }
  return dirty;
}

/** Drops a session the Host deleted or the user deleted here, before the next refresh. */
export function forgetLocalHostSession(sessionId: string): void {
  if (rows.delete(sessionId)) localHostChanged();
}

/** Applies a known metadata change so lists reflect it before the next refresh. */
export function patchLocalHostSession(
  sessionId: string,
  patch: Partial<Pick<HostSessionSummary, "title" | "archived" | "pinned" | "linkedWorkItem">>,
): void {
  const row = rows.get(sessionId);
  if (!row) return;
  rows.set(sessionId, { ...row, summary: { ...row.summary, ...patch } });
  localHostChanged();
}
