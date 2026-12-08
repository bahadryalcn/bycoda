import { t } from "../../../shared/i18n";
import { PROJECTLESS_PROJECT_ID } from "../../../shared/model/host-contracts/projectless-sessions";
import { pathKey } from "../../../shared/lib/paths";
import { looksLikeProject } from "../../projects/model/recents";
import type { InboxItem } from "../../inbox/model/githubTasks";
import { projectDisplayNameFrom } from "../../projects/model/projectNames";
import { loadTabGroupLabels, subscribeTabGroupLabels } from "../../workspace/model/tabGroups";

export type NotificationProject = {
  id: string;
  name: string;
  detail: string;
  kind: "repository" | "local" | "linear" | "jira";
  paths: string[];
};

const CATALOG_KEY = "bycoda.notificationProjects.v2";
const CATALOG_CHANGE = "bycoda:notification-projects-change";
let catalogValue: string | null | undefined;
let catalog: NotificationProject[] = [];

function localProjectId(path: string): string {
  return `local:${pathKey(path)}`;
}

function localNotificationProject(
  path: string,
  labels: Record<string, string>,
): NotificationProject {
  return {
    id: localProjectId(path),
    name: projectDisplayNameFrom(path, labels),
    detail: path,
    kind: "local",
    paths: [path],
  };
}

/**
 * The notification subject of a conversation by its cwd. Chats without a project (`"~"`) have no
 * project to match, so they share one stable "Standalone chats" subject and follow the global settings.
 */
export function sessionNotificationProject(cwd: string): NotificationProject | undefined {
  if (cwd === "~")
    return {
      id: PROJECTLESS_PROJECT_ID,
      name: t("Standalone chats"),
      detail: "",
      kind: "local",
      paths: [],
    };
  return knownNotificationProject(cwd);
}

export function knownNotificationProject(path: string): NotificationProject | undefined {
  return knownNotificationProjectFrom(path, loadNotificationProjects(), loadTabGroupLabels());
}

function knownNotificationProjectFrom(
  path: string,
  stored: readonly NotificationProject[],
  labels: Record<string, string>,
): NotificationProject | undefined {
  if (!looksLikeProject(path)) return;
  const key = pathKey(path);
  const project =
    stored.find((project) => project.paths.some((entry) => pathKey(entry) === key)) ??
    localNotificationProject(path, labels);
  return {
    ...project,
    name: projectDisplayNameFrom(path, labels),
  };
}

export function knownNotificationProjectSelection(paths: readonly string[]): {
  projects: NotificationProject[];
} {
  return knownNotificationProjectSelectionFrom(
    paths,
    loadNotificationProjects(),
    loadTabGroupLabels(),
  );
}

/** `knownNotificationProjectSelection` over a given catalog and labels (see `notificationProjectsViewSnapshot`), so render reads no store. */
export function knownNotificationProjectSelectionFrom(
  paths: readonly string[],
  stored: readonly NotificationProject[],
  labels: Record<string, string>,
): { projects: NotificationProject[] } {
  const requested = new Map(paths.filter(looksLikeProject).map((path) => [pathKey(path), path]));
  const projects = new Map<string, NotificationProject>();
  const firstByPath = new Map<string, NotificationProject>();
  for (const project of stored) {
    const storedPaths = project.paths;
    let include = storedPaths.length === 0;
    for (const path of storedPaths) {
      const key = pathKey(path);
      if (!requested.has(key)) continue;
      include = true;
      // Keep the same precedence as the single-path lookup.
      if (!firstByPath.has(key)) firstByPath.set(key, project);
    }
    if (include) projects.set(project.id, project);
  }
  for (const [key, path] of requested) {
    const storedProject = firstByPath.get(key);
    const project = storedProject
      ? { ...storedProject, name: projectDisplayNameFrom(path, labels) }
      : localNotificationProject(path, labels);
    projects.set(project.id, project);
  }
  return { projects: [...projects.values()] };
}

let snapshotCache: {
  json: string;
  value: { catalog: NotificationProject[]; labels: Record<string, string> };
} | null = null;

/** The catalog and labels of the current snapshot, with one identity while the snapshot string is unchanged (for `useSyncExternalStore`). */
export function notificationProjectsViewSnapshot() {
  const json = notificationProjectsSnapshot();
  if (snapshotCache?.json !== json) {
    const [catalog, labels] = JSON.parse(json) as [NotificationProject[], Record<string, string>];
    snapshotCache = { json, value: { catalog, labels } };
  }
  return snapshotCache.value;
}

export function loadNotificationProjects(): NotificationProject[] {
  try {
    const value = localStorage.getItem(CATALOG_KEY);
    if (value === catalogValue) return catalog;
    catalogValue = value;
    catalog = [];
    const parsed: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(parsed)) return catalog;
    catalog = parsed.filter(
      (value): value is NotificationProject =>
        value &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        typeof value.detail === "string" &&
        ["repository", "local", "linear", "jira"].includes(value.kind) &&
        Array.isArray(value.paths) &&
        value.paths.every((path: unknown) => typeof path === "string"),
    );
    return catalog;
  } catch {
    return catalog;
  }
}

export function rememberNotificationProjects(projects: readonly NotificationProject[]) {
  const current = loadNotificationProjects();
  const byId = new Map(current.map((project) => [project.id, project]));
  for (const project of projects) {
    const previous = byId.get(project.id);
    byId.set(project.id, {
      ...project,
      paths: [...new Set([...(previous?.paths ?? []), ...project.paths])],
    });
  }
  const nextProjects = [...byId.values()];
  const next = JSON.stringify(nextProjects);
  if (next === JSON.stringify(current)) return;
  catalog = nextProjects;
  try {
    localStorage.setItem(CATALOG_KEY, next);
    catalogValue = next;
  } catch {
    // Keep the catalog in memory when browser storage is unavailable.
  }
  window.dispatchEvent(new Event(CATALOG_CHANGE));
}

export function notificationProjectsSnapshot(): string {
  return JSON.stringify([loadNotificationProjects(), loadTabGroupLabels()]);
}

export function subscribeNotificationProjects(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === CATALOG_KEY ||
      event.key === null ||
      event.key.startsWith("bycoda:tab-group:")
    )
      listener();
  };
  window.addEventListener(CATALOG_CHANGE, listener);
  window.addEventListener("storage", onStorage);
  const unsubscribeLabels = subscribeTabGroupLabels(listener);
  return () => {
    unsubscribeLabels();
    window.removeEventListener(CATALOG_CHANGE, listener);
    window.removeEventListener("storage", onStorage);
  };
}

type NotificationWorkItem = Pick<InboxItem, "provider" | "repo" | "url"> &
  Partial<Pick<InboxItem, "projectPath" | "projectId" | "projectName" | "teamId" | "teamName">>;

function localInboxPath(item: NotificationWorkItem): string | undefined {
  if (item.provider === "jira" || item.provider === "linear") return;
  return item.projectPath && looksLikeProject(item.projectPath) ? item.projectPath : undefined;
}

export function inboxNotificationProjectId(item: NotificationWorkItem): string {
  const path = localInboxPath(item);
  return path ? localProjectId(path) : providerNotificationProject(item).id;
}

function inboxProjectWithLabels(
  item: NotificationWorkItem,
  readLabels: typeof loadTabGroupLabels,
): NotificationProject {
  const path = localInboxPath(item);
  if (path) return { ...localNotificationProject(path, readLabels()), kind: "repository" };
  return providerNotificationProject(item);
}

export function inboxNotificationProject(item: NotificationWorkItem): NotificationProject {
  return inboxProjectWithLabels(item, loadTabGroupLabels);
}

export function rememberInboxNotificationProjects(items: readonly NotificationWorkItem[]): void {
  let labels: Record<string, string> | undefined;
  const readLabels = () => (labels ??= loadTabGroupLabels());
  rememberNotificationProjects(items.map((item) => inboxProjectWithLabels(item, readLabels)));
}

function providerNotificationProject(item: NotificationWorkItem): NotificationProject {
  if (item.provider === "jira") {
    let site = "unknown";
    try {
      site = new URL(item.url).host.toLowerCase();
    } catch {
      // Preserve a usable project identity even if a provider omits the URL.
    }
    return {
      id: `jira:${site}:project:${item.teamId || item.repo.toLowerCase() || "unknown"}`,
      name: item.teamName || item.repo || "Jira project",
      detail: `Jira · ${site}`,
      kind: "jira",
      paths: [],
    };
  }
  if (item.provider === "linear") {
    const project = item.projectId?.trim();
    return {
      id: project
        ? `linear:project:${project}`
        : `linear:team:${item.teamId || "unknown"}:unassigned`,
      name: project ? item.projectName || project : "Standalone chats",
      detail: `Linear · ${item.teamName || item.teamId || "Unknown team"}`,
      kind: "linear",
      paths: [],
    };
  }
  const remote = repositoryProject(item.url, item.repo);
  if (remote) return remote;
  return {
    id: `repository:${item.provider}:${item.repo.toLowerCase()}`,
    name: item.repo,
    detail: item.provider,
    kind: "repository",
    paths: [],
  };
}

function repositoryProject(remote: string, repo?: string): NotificationProject | undefined {
  try {
    const scp = remote.match(/^(?:[^@/]+@)?([^/:]+):(.+)$/);
    const url = new URL(
      remote.includes("://") ? remote : scp ? `ssh://${scp[1]}/${scp[2]}` : remote,
    );
    if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return;
    const name = (repo ?? url.pathname).replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
    if (!url.hostname || !name.includes("/")) return;
    const host = url.host.toLowerCase();
    return {
      id: `repository:${host}/${name.toLowerCase()}`,
      name,
      detail: host,
      kind: "repository",
      paths: [],
    };
  } catch {
    return;
  }
}
