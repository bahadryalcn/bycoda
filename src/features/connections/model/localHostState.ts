import { isRemoteProjectPath, normalizeProjectPath } from "../../../shared/lib/paths";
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

export function setLocalHostMachine(found: RemoteMachine): LocalHostIdentity {
  machine = found;
  identity = { machineId: found.id, environmentId: found.environmentId };
  localHostChanged();
  return identity;
}

export const localHostProjectKey = (cwd: string) => normalizeProjectPath(cwd);

/** The Host project already known for a local folder. */
export function localHostProject(cwd: string): HostProject | undefined {
  return projectsByKey.get(localHostProjectKey(cwd));
}

/** Records a project; true when it was new or changed. */
export function setLocalHostProject(project: HostProject): boolean {
  const key = localHostProjectKey(project.cwd);
  if (projectsByKey.get(key)?.id === project.id) return false;
  projectsByKey.set(key, project);
  return true;
}

export function forgetLocalHostProject(cwd: string): void {
  projectsByKey.delete(localHostProjectKey(cwd));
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
    rows.set(summary.id, { summary, projectId: project.id, cwd: project.cwd });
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
