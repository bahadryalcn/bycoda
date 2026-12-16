import { isRemoteProjectPath, sameProjectPath, slash } from "../../../shared/lib/paths";
import { REMOTE_PATH_PREFIX as REMOTE_PROJECT_PREFIX } from "../../../shared/lib/remotePaths";
import type { HostProject } from "./protocol";

/** A rail project whose folder lives on another machine. */
export type RemoteProject = {
  key: string;
  environmentId: string;
  /** The host's ID for this folder. */
  projectId: string;
  /** The folder's path on the host. */
  cwd: string;
};

const KEY = "bycoda.remote-projects.v2";
export const REMOTE_PROJECTS_CHANGED = "bycoda:remote-projects-changed";

export function remoteProjectKey(environmentId: string, cwd: string): string {
  return remotePath(environmentId, slash(cwd).replace(/\/+$/, ""));
}

/** How this app addresses a path on another machine: under that machine's
 * `remote://<environment>/` root, so every file view can tell where it lives. */
export function remotePath(environmentId: string, hostPath: string): string {
  const path = slash(hostPath);
  // Keep the second leading slash of a Windows UNC path.
  return `${REMOTE_PROJECT_PREFIX}${environmentId}/${path.startsWith("//") ? path.slice(1) : path.replace(/^\/+/, "")}`;
}

/** Git follows the tab's selected checkout, independently of the file/terminal cwd. */
export function remoteSessionGitCwd(
  project: Pick<RemoteProject, "environmentId" | "cwd">,
  gitCwd: string,
  projectCwd: string,
  tabCwd?: string,
): string {
  const cwd = tabCwd ?? (gitCwd !== projectCwd ? gitCwd : project.cwd);
  return isRemoteProjectPath(cwd) ? cwd : remotePath(project.environmentId, cwd);
}

/** The machine and host path behind a `remote://` path. */
export function parseRemotePath(
  path: string,
): { environmentId: string; hostPath: string } | undefined {
  if (!isRemoteProjectPath(path)) return undefined;
  const rest = slash(path).slice(REMOTE_PROJECT_PREFIX.length);
  const separator = rest.indexOf("/");
  if (separator <= 0) return undefined;
  const hostPath = rest.slice(separator + 1);
  return {
    environmentId: rest.slice(0, separator),
    // Saved drive roots omit the trailing slash. A bare drive is relative on Windows.
    hostPath: /^[A-Za-z]:$/.test(hostPath)
      ? hostPath + "/"
      : /^[A-Za-z]:\//.test(hostPath)
        ? hostPath
        : `/${hostPath}`,
  };
}

/** Last parsed registry, keyed by its raw localStorage string, so unchanged reads skip JSON.parse. */
let parsedRegistry: { raw: string | null; projects: Record<string, RemoteProject> } | undefined;

function readAll(): Record<string, RemoteProject> {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return {};
  }
  if (parsedRegistry?.raw === raw) return parsedRegistry.projects;
  let projects: Record<string, RemoteProject> = {};
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (value && typeof value === "object") projects = value as Record<string, RemoteProject>;
  } catch {
    /* a corrupt registry reads as empty until the next write replaces it */
  }
  parsedRegistry = { raw, projects };
  return projects;
}

export function remoteProjectFor(path: string): RemoteProject | undefined {
  const parsed = parseRemotePath(path);
  if (!parsed) return undefined;
  const key = remoteProjectKey(parsed.environmentId, parsed.hostPath);
  const projects = readAll();
  return (
    projects[key] ??
    Object.values(projects).find(
      (project) => remoteProjectKey(project.environmentId, project.cwd) === key,
    )
  );
}

/** Subscribes to registry writes in this window and storage changes in other windows. */
export function subscribeRemoteProjects(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === KEY) onChange();
  };
  window.addEventListener(REMOTE_PROJECTS_CHANGED, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(REMOTE_PROJECTS_CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** A primitive snapshot stays identical while the registered project is unchanged. */
export function remoteProjectSnapshot(path: string): string {
  return JSON.stringify(remoteProjectFor(path) ?? null);
}

export function rememberRemoteProject(environmentId: string, project: HostProject): RemoteProject {
  const remote: RemoteProject = {
    key: remoteProjectKey(environmentId, project.cwd),
    environmentId,
    projectId: project.id,
    cwd: project.cwd,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [remote.key]: remote }));
  } catch {
    /* the rail entry still works for this session */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REMOTE_PROJECTS_CHANGED));
  return remote;
}

/** Opens a folder on a machine's host and saves it as a remote project; the
 * caller adds the returned key to the rail. */
export async function openRemoteProject(
  request: (method: string, params: unknown) => Promise<unknown>,
  environmentId: string,
  cwd: string,
): Promise<RemoteProject> {
  const project = (await request("projects.open", { cwd })) as HostProject;
  if (!project || typeof project.cwd !== "string" || typeof project.id !== "string")
    throw new Error("projects.open returned a malformed result");
  return rememberRemoteProject(environmentId, project);
}

/** Old hosts registered multiple IDs for one folder. Only the owning host can
 * prove filesystem equivalence (including case, separators and symlinks).
 * Never infer it from the session cwd, which may be a worktree or another folder.
 */
export async function verifyRemoteProjectAlias(
  request: (method: string, params: unknown) => Promise<unknown>,
  project: Pick<RemoteProject, "projectId" | "cwd">,
  actualProjectId: string,
): Promise<void> {
  if (actualProjectId === project.projectId) return;
  const mismatch = () => new Error("This session belongs to a different host project");
  const projects = (await request("projects.list", {})) as HostProject[];
  if (!Array.isArray(projects)) throw mismatch();
  const expected = projects.find((entry) => entry.id === project.projectId);
  const actual = projects.find((entry) => entry.id === actualProjectId);
  if (
    typeof expected?.cwd !== "string" ||
    typeof actual?.cwd !== "string" ||
    !sameProjectPath(expected.cwd, project.cwd)
  )
    throw mismatch();
  const resolved = await Promise.all(
    [expected, actual].map(async (entry) => {
      const value = (await request("projects.open", { cwd: entry.cwd })) as HostProject;
      if (!value || typeof value.id !== "string" || !value.id) throw mismatch();
      return value.id;
    }),
  );
  if (resolved[0] !== resolved[1]) throw mismatch();
}

export function remoteProjectsOn(environmentId: string): RemoteProject[] {
  return Object.values(readAll()).filter((project) => project.environmentId === environmentId);
}
