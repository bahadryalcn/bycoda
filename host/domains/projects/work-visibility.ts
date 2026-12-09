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
  const stripped = cwd.replace(/^\\\\\?\\(?=[A-Za-z]:[\\/])/, "");
  const key = stripped.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^[A-Za-z]:(?:\/|$)/.test(key) || key.startsWith("//") ? key.toLowerCase() : key;
}

/**
 * Chooses one canonical project row when a folder has legacy duplicate spellings.
 * When the desktop reports its current spelling, that spelling wins (then lowest id),
 * matching `projects.directory`. Without a desktop spelling, prefer clean native spellings
 * (no trailing slash, Windows backslash separator) and keep registration order on ties.
 */
export function selectCanonicalProject<T extends { id: string; cwd: string }>(
  matches: readonly T[],
  preferredCwd?: string,
): T {
  if (matches.length <= 1) return matches[0]!;
  if (preferredCwd !== undefined) {
    return [...matches].sort(
      (a, b) =>
        Number(b.cwd === preferredCwd) - Number(a.cwd === preferredCwd) || a.id.localeCompare(b.id),
    )[0]!;
  }
  const score = (cwd: string) => {
    const noTrailingSlash = cwd.length > 3 && /[\\/]+$/.test(cwd) ? 0 : 1;
    const windowsDrive = /^[A-Za-z]:[\\/]/.test(cwd);
    const nativeSeparator = windowsDrive ? (cwd.includes("\\") && !cwd.includes("/") ? 1 : 0) : 1;
    return noTrailingSlash * 2 + nativeSeparator;
  };
  let best = matches[0]!;
  let bestScore = score(best.cwd);
  for (let i = 1; i < matches.length; i++) {
    const candidate = matches[i]!;
    const candidateScore = score(candidate.cwd);
    if (candidateScore > bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  return best;
}

/** Keeps one canonical row per folder key from an already-loaded project list, synchronously. */
export function deduplicateProjects<T extends { id: string; cwd: string }>(
  projects: readonly T[],
  preferredProjectCwd?: (folderKey: string) => string | undefined,
): T[] {
  if (projects.length < 2) return [...projects];
  const byKey = new Map<string, T[]>();
  for (const project of projects) {
    const key = workFolderKey(project.cwd);
    const list = byKey.get(key);
    if (list) list.push(project);
    else byKey.set(key, [project]);
  }
  if (byKey.size === projects.length) return [...projects];
  return [...byKey.entries()].map(([key, matches]) =>
    selectCanonicalProject(matches, preferredProjectCwd?.(key)),
  );
}

type CanonicalProjectStore = {
  project(id: string): Promise<{ id: string; cwd: string; name: string }>;
  canonicalProject?(id: string): Promise<{ id: string; cwd: string; name: string }>;
  projectFolderIds?(id: string): Promise<string[]>;
  sameProject?(a: string | undefined, b: string | undefined): Promise<boolean>;
};

export async function resolveCanonicalProject<T extends { id: string; cwd: string; name: string }>(
  store: { project(id: string): Promise<T>; canonicalProject?(id: string): Promise<T> },
  id: string,
): Promise<T> {
  return store.canonicalProject ? store.canonicalProject(id) : store.project(id);
}

export async function resolveCanonicalProjectId(
  store: { canonicalProject?(id: string): Promise<{ id: string }> } | undefined,
  id: string,
): Promise<string> {
  return store?.canonicalProject ? (await store.canonicalProject(id)).id : id;
}

export async function resolveProjectFolderIds(
  store: Pick<CanonicalProjectStore, "projectFolderIds"> | undefined,
  id: string,
): Promise<string[]> {
  return store?.projectFolderIds ? store.projectFolderIds(id).catch(() => [id]) : [id];
}

export async function isSameProject(
  store: Pick<CanonicalProjectStore, "sameProject"> | undefined,
  a: string | undefined,
  b: string | undefined,
): Promise<boolean> {
  if (!a || !b) return a === b;
  if (a === b) return true;
  return store?.sameProject ? store.sameProject(a, b) : false;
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
