import type { HostProjectDirectory } from "../../../src/shared/model/host-contracts/projects";
import { HostDomainOutcomeError, type HostDomainContext } from "../context";

export type WorkVisibility = {
  projectIds: ReadonlySet<string>;
  folders: ReadonlySet<string>;
  /** No current desktop directory: nothing is admitted, but nothing is known to be excluded. */
  unavailable?: true;
};
export type WorkVisibilityLoader = (
  context: HostDomainContext,
) => Promise<WorkVisibility | undefined>;

export function workFolderKey(cwd: string): string {
  const key = cwd.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^[A-Za-z]:(?:\/|$)/.test(key) || key.startsWith("//") ? key.toLowerCase() : key;
}

export function workVisibility(directory: HostProjectDirectory): WorkVisibility {
  if (!directory.privacyReady)
    return { projectIds: new Set(), folders: new Set(), unavailable: true };
  const { projects } = directory;
  return {
    projectIds: new Set(projects.flatMap(({ id, aliasIds }) => [id, ...(aliasIds ?? [])])),
    folders: new Set(projects.map(({ cwd }) => workFolderKey(cwd))),
  };
}

export function visibleWorkProject(scope: WorkVisibility | undefined, projectId: string): boolean {
  return !scope || scope.projectIds.has(projectId);
}

type EpicProjects = { projectIds: readonly string[]; leadProjectId: string };

export function visibleWorkEpic(scope: WorkVisibility | undefined, epic: EpicProjects): boolean {
  return (
    !scope ||
    (epic.projectIds.length > 0 &&
      scope.projectIds.has(epic.leadProjectId) &&
      epic.projectIds.every((id) => scope.projectIds.has(id)))
  );
}

export function workEpicProjects(epic: EpicProjects | undefined): readonly string[] {
  return epic ? [epic.leadProjectId, ...epic.projectIds] : [];
}

export function requireWorkVisibility(allowed: boolean): void {
  if (!allowed)
    throw new HostDomainOutcomeError("This private workspace is no longer available.", "not-sent");
}

/** One request's visibility: what it may see, and which projects it depends on. */
export interface WorkAccess {
  /** What this request may see; undefined when the caller is not limited. */
  readonly scope: WorkVisibility | undefined;
  admit(): Promise<WorkVisibility | undefined>;
  /** Projects and folders this request changes or returns. */
  touch(projectIds: Iterable<string>, folders?: Iterable<string>): void;
  /** What was visible at admission, without what is excluded by now. */
  latest(): Promise<WorkVisibility | undefined>;
  /** False once a touched project is excluded. Other projects and a missing directory never
   * cancel work that was already admitted. */
  retained(): Promise<boolean>;
}

export function createWorkAccess(
  load: WorkVisibilityLoader | undefined,
  context: HostDomainContext,
): WorkAccess {
  let scope: WorkVisibility | undefined;
  const touchedProjects = new Set<string>();
  const touchedFolders = new Set<string>();
  return {
    get scope() {
      return scope;
    },
    async admit() {
      scope = await load?.(context);
      return scope;
    },
    touch(projectIds, folders = []) {
      for (const id of projectIds) touchedProjects.add(id);
      for (const folder of folders) touchedFolders.add(workFolderKey(folder));
    },
    async latest() {
      if (!scope || !load) return scope;
      const current = await load(context);
      if (current?.unavailable) return scope;
      const keep = (from: ReadonlySet<string>, now?: ReadonlySet<string>) =>
        new Set([...from].filter((key) => now?.has(key)));
      scope = {
        projectIds: keep(scope.projectIds, current?.projectIds),
        folders: keep(scope.folders, current?.folders),
      };
      return scope;
    },
    async retained() {
      if (!scope || !load || touchedProjects.size + touchedFolders.size === 0) return true;
      const current = await load(context);
      if (!current) return false;
      return (
        current.unavailable === true ||
        ([...touchedProjects].every((id) => current.projectIds.has(id)) &&
          [...touchedFolders].every((folder) => current.folders.has(folder)))
      );
    },
  };
}
