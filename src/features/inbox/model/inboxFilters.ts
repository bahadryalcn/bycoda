import {
  filterInboxItems,
  inboxItemStatus,
  type InboxItem,
  type InboxKind,
  type InboxProvider,
} from "./githubTasks";
import { pathKey } from "../../../shared/lib/paths";
import { githubRepositoryFilterKey, hiddenGithubRepositories } from "./inboxRepositoryFilters";
import { timeFilterStart, type SessionTimeFilter } from "../../sessions/model/sessionFilters";
import { isInboxProviderEnabled } from "../../settings/public/experimentalFeatures";

export type InboxTimeFilter = SessionTimeFilter;

export type InboxStatusFilter = {
  open: boolean;
  draft: boolean;
  closed: boolean;
  merged: boolean;
};

export type InboxFilters = {
  assignedToMe: boolean;
  /** Jira account ids, ORed with Assigned to me and Unassigned. */
  jiraAssignees?: string[];
  jiraUnassigned?: boolean;
  /** Actual workflow status names, independent of Open/Closed categories. */
  jiraStatuses?: string[];
  hiddenProjects: string[];
  /** Linear project ids to hide. `LINEAR_NO_PROJECT` stands for issues outside every project. */
  hiddenLinearProjects: string[];
  hiddenKinds: InboxKind[];
  time: InboxTimeFilter;
  status: InboxStatusFilter;
  /** GitHub status filter; omitted uses `DEFAULT_GITHUB_STATUS_FILTER` (open + draft only). */
  githubStatus?: InboxStatusFilter;
  /** True once the user explicitly changed GitHub repository selection. */
  githubProjectsCustomized?: boolean;
};

/**
 * Stands in for "issue belongs to no Linear project" so that bucket is as
 * hideable as a real one. Not a valid Linear id, so it can never collide.
 */
export const LINEAR_NO_PROJECT = "~none";

export type LinearProjectOption = {
  id: string;
  name: string;
};

export const DEFAULT_INBOX_STATUS_FILTER: InboxStatusFilter = {
  open: false,
  draft: false,
  closed: false,
  merged: false,
};

/** GitHub Inbox starts with only open and draft items (never closed or merged). */
export const DEFAULT_GITHUB_STATUS_FILTER: InboxStatusFilter = {
  open: true,
  draft: true,
  closed: false,
  merged: false,
};

export function sameInboxStatusFilter(a: InboxStatusFilter, b: InboxStatusFilter): boolean {
  return a.open === b.open && a.draft === b.draft && a.closed === b.closed && a.merged === b.merged;
}

export const DEFAULT_INBOX_FILTERS: InboxFilters = {
  assignedToMe: false,
  jiraAssignees: [],
  jiraUnassigned: false,
  jiraStatuses: [],
  hiddenProjects: [],
  hiddenLinearProjects: [],
  hiddenKinds: [],
  time: "all",
  status: DEFAULT_INBOX_STATUS_FILTER,
};

export type InboxSource = InboxProvider;

export type ConnectableInboxSource = InboxSource;

/** `null` means the status check has not resolved yet. */
export type InboxSourceConnections = Record<ConnectableInboxSource, boolean | null>;

export const INBOX_SOURCE_LABELS: Record<InboxSource, string> = {
  github: "GitHub",
  linear: "Linear",
  jira: "Jira",
  gitlab: "GitLab",
  azuredevops: "ADO",
};

export function visibleInboxSources(connections: InboxSourceConnections): InboxSource[] {
  const sources: InboxSource[] = [];
  if (connections.github !== false) sources.push("github");
  if (isInboxProviderEnabled("linear") && connections.linear !== false) sources.push("linear");
  if (connections.jira !== false) sources.push("jira");
  if (isInboxProviderEnabled("gitlab") && connections.gitlab !== false) sources.push("gitlab");
  if (isInboxProviderEnabled("azuredevops") && connections.azuredevops !== false)
    sources.push("azuredevops");
  return sources;
}

export function connectableInboxSources(
  connections: InboxSourceConnections,
): ConnectableInboxSource[] {
  const sources: ConnectableInboxSource[] = [];
  if (connections.github === false) sources.push("github");
  if (isInboxProviderEnabled("linear") && connections.linear === false) sources.push("linear");
  if (connections.jira === false) sources.push("jira");
  if (isInboxProviderEnabled("gitlab") && connections.gitlab === false) sources.push("gitlab");
  if (isInboxProviderEnabled("azuredevops") && connections.azuredevops === false)
    sources.push("azuredevops");
  return sources;
}

/** Account-wide issue trackers: no local repos, no PRs, no draft/merged states. */
export function isTrackerSource(source?: InboxSource): boolean {
  return source === "linear" || source === "jira";
}

export function resolveInboxSource(
  source: InboxSource,
  connections: InboxSourceConnections,
): InboxSource {
  const visible = visibleInboxSources(connections);
  return visible.includes(source) ? source : (visible[0] ?? "github");
}

const FILTERS_KEY = "bycoda.inboxFilters";
const SOURCE_KEY = "bycoda.inboxSource";
const CONNECTIONS_KEY = "bycoda.inboxConnections";

const UNKNOWN_CONNECTIONS: InboxSourceConnections = {
  github: null,
  linear: null,
  jira: null,
  gitlab: null,
  azuredevops: null,
};

export function loadInboxSource(): InboxSource {
  try {
    const raw = localStorage.getItem(SOURCE_KEY);
    return raw === "linear" || raw === "jira" || raw === "gitlab" || raw === "azuredevops"
      ? raw
      : "github";
  } catch {
    return "github";
  }
}

export function saveInboxSource(source: InboxSource) {
  try {
    localStorage.setItem(SOURCE_KEY, source);
  } catch {
    // private mode / quota
  }
}

function connectFlag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Seeded from the last known answer so a returning user does not watch every
 * tab paint and then drop two. A wrong guess corrects itself on the read.
 */
export function loadInboxConnections(): InboxSourceConnections {
  try {
    const raw = localStorage.getItem(CONNECTIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return UNKNOWN_CONNECTIONS;
    const record = parsed as Record<string, unknown>;
    return {
      github: connectFlag(record.github),
      linear: connectFlag(record.linear),
      jira: connectFlag(record.jira),
      gitlab: connectFlag(record.gitlab),
      azuredevops: connectFlag(record.azuredevops),
    };
  } catch {
    return UNKNOWN_CONNECTIONS;
  }
}

export function saveInboxConnections(connections: InboxSourceConnections) {
  try {
    localStorage.setItem(CONNECTIONS_KEY, JSON.stringify(connections));
  } catch {
    // private mode / quota
  }
}

export function loadInboxFilters(): InboxFilters {
  try {
    const raw = localStorage.getItem(FILTERS_KEY);
    if (!raw) return DEFAULT_INBOX_FILTERS;
    const parsed = JSON.parse(raw) as Partial<InboxFilters>;
    return {
      assignedToMe: parsed.assignedToMe === true,
      jiraAssignees: filterStrings(parsed.jiraAssignees),
      jiraUnassigned: parsed.jiraUnassigned === true,
      jiraStatuses: filterStrings(parsed.jiraStatuses),
      hiddenProjects: Array.isArray(parsed.hiddenProjects)
        ? parsed.hiddenProjects.filter(
            (path): path is string => typeof path === "string" && path.length > 0,
          )
        : [],
      hiddenLinearProjects: Array.isArray(parsed.hiddenLinearProjects)
        ? parsed.hiddenLinearProjects.filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          )
        : [],
      hiddenKinds: Array.isArray(parsed.hiddenKinds)
        ? parsed.hiddenKinds.filter(isGithubInboxKind)
        : [],
      time: isTimeFilter(parsed.time) ? parsed.time : "all",
      status: {
        open: parsed.status?.open === true,
        draft: parsed.status?.draft === true,
        closed: parsed.status?.closed === true,
        merged: parsed.status?.merged === true,
      },
      ...(parsed.githubStatus && typeof parsed.githubStatus === "object"
        ? {
            githubStatus: {
              open: parsed.githubStatus.open === true,
              draft: parsed.githubStatus.draft === true,
              closed: parsed.githubStatus.closed === true,
              merged: parsed.githubStatus.merged === true,
            },
          }
        : {}),
      ...(parsed.githubProjectsCustomized === true ? { githubProjectsCustomized: true } : {}),
    };
  } catch {
    return DEFAULT_INBOX_FILTERS;
  }
}

export function saveInboxFilters(filters: InboxFilters) {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // private mode / quota
  }
}

export function pruneInboxFilters(
  filters: InboxFilters,
  projectPaths: Iterable<string>,
): InboxFilters {
  const known = new Set([...projectPaths].map(pathKey));
  const hiddenProjects = filters.hiddenProjects.filter(
    (path) => path.startsWith("github:") || known.has(pathKey(path)),
  );
  if (hiddenProjects.length === filters.hiddenProjects.length) return filters;
  return { ...filters, hiddenProjects };
}

export function hasActiveInboxFilters(
  filters: InboxFilters,
  source?: InboxSource,
  /** Teams live outside InboxFilters — they narrow the fetch and are shared with Settings. */
  hiddenLinearTeamIds: readonly string[] = [],
  /** Same for Jira projects. */
  hiddenJiraProjectIds: readonly string[] = [],
): boolean {
  const effectiveStatus = effectiveInboxStatus(filters, source);
  const statusActive = isTrackerSource(source)
    ? effectiveStatus.open || effectiveStatus.closed
    : source === "github"
      ? !sameInboxStatusFilter(effectiveStatus, DEFAULT_GITHUB_STATUS_FILTER)
      : effectiveStatus.open ||
        effectiveStatus.draft ||
        effectiveStatus.closed ||
        effectiveStatus.merged;
  return (
    filters.assignedToMe ||
    (source === "jira" && jiraActiveFilterCount(filters) > 0) ||
    (source === "linear" && hiddenLinearTeamIds.length > 0) ||
    (source === "jira" && hiddenJiraProjectIds.length > 0) ||
    (source === "linear"
      ? filters.hiddenLinearProjects.length > 0
      : source !== "jira" &&
        filters.hiddenProjects.some(
          (path) => !source || source === "github" || !path.startsWith("github:"),
        )) ||
    (isTrackerSource(source) ? false : filters.hiddenKinds.length > 0) ||
    filters.time !== "all" ||
    statusActive
  );
}

/** No status box checked means "no restriction", so the fetch has to widen with it. */
export function inboxFetchState(filters: InboxFilters, source?: InboxSource): "open" | "all" {
  const { open, draft, closed, merged } = effectiveInboxStatus(filters, source);
  if (closed || merged) return "all";
  return open || draft ? "open" : "all";
}

export function filterInboxByProject(
  items: readonly InboxItem[],
  hiddenProjects: Iterable<string>,
): InboxItem[] {
  const paths = [...hiddenProjects];
  const hidden = new Set(paths.map(pathKey));
  const repositories = hiddenGithubRepositories(paths);
  if (hidden.size === 0) return [...items];
  return items.filter((item) => {
    if (item.provider === "github" && repositories.has(githubRepositoryFilterKey(item.repo)))
      return false;
    const path = item.projectPath ? pathKey(item.projectPath) : "";
    if (!path) return true;
    return !hidden.has(path);
  });
}

/**
 * Every distinct Linear project across `items`, name-sorted, with a trailing
 * "No project" row when any issue sits outside a project. Derived from the
 * fetched issues because Linear projects are not fetched separately.
 */
export function linearProjectOptions(items: readonly InboxItem[]): LinearProjectOption[] {
  const byId = new Map<string, string>();
  let unassigned = false;
  for (const item of items) {
    if (item.provider !== "linear") continue;
    const id = item.projectId?.trim() ?? "";
    if (!id) {
      unassigned = true;
      continue;
    }
    if (!byId.has(id)) byId.set(id, item.projectName?.trim() || id);
  }
  const options = [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (unassigned) options.push({ id: LINEAR_NO_PROJECT, name: "No project" });
  return options;
}

export function filterInboxByLinearProject(
  items: readonly InboxItem[],
  hiddenProjects: Iterable<string>,
): InboxItem[] {
  const hidden = new Set(hiddenProjects);
  if (hidden.size === 0) return [...items];
  return items.filter((item) => {
    if (item.provider !== "linear") return true;
    const id = item.projectId?.trim() || LINEAR_NO_PROJECT;
    return !hidden.has(id);
  });
}

export function filterInboxByKind(
  items: readonly InboxItem[],
  hiddenKinds: Iterable<InboxKind>,
): InboxItem[] {
  const hidden = new Set(hiddenKinds);
  if (hidden.size === 0) return [...items];
  return items.filter((item) => !hidden.has(item.kind));
}

export function filterInboxByStatus(
  items: readonly InboxItem[],
  status: InboxStatusFilter,
): InboxItem[] {
  const any = status.open || status.draft || status.closed || status.merged;
  if (!any) return [...items];
  return items.filter((item) => {
    const label = inboxItemStatus(item);
    if (status.open && label === "Open") return true;
    if (status.draft && label === "Draft") return true;
    if (status.closed && label === "Closed") return true;
    if (status.merged && label === "Merged") return true;
    return false;
  });
}

export function filterInboxByTime<T extends Pick<InboxItem, "updatedAt">>(
  items: readonly T[],
  time: InboxTimeFilter,
  now: number,
): T[] {
  if (time === "all") return [...items];
  const start = timeFilterStart(time, now);
  return items.filter((item) => {
    const updated = Date.parse(item.updatedAt);
    return Number.isFinite(updated) && updated >= start;
  });
}

export function filterInboxByProvider(
  items: readonly InboxItem[],
  source: InboxSource,
): InboxItem[] {
  return items.filter((item) => item.provider === source);
}

export function applyInboxFilters(
  items: readonly InboxItem[],
  filters: InboxFilters,
  query: string,
  now = Date.now(),
  source?: InboxSource,
): InboxItem[] {
  const scoped = filterInboxByJira(
    source ? filterInboxByProvider(items, source) : [...items],
    filters,
  );
  const hiddenProjects =
    isTrackerSource(source) ||
    ((source === "gitlab" || source === "azuredevops") && filters.assignedToMe)
      ? []
      : filters.hiddenProjects;
  const hiddenKinds = isTrackerSource(source) ? [] : filters.hiddenKinds;
  return filterInboxItems(
    filterInboxByStatus(
      filterInboxByTime(
        filterInboxByKind(
          filterInboxByLinearProject(
            filterInboxByProject(scoped, hiddenProjects),
            filters.hiddenLinearProjects,
          ),
          hiddenKinds,
        ),
        filters.time,
        now,
      ),
      effectiveInboxStatus(filters, source),
    ),
    query,
  );
}

export function effectiveInboxStatus(
  filters: InboxFilters,
  source?: InboxSource,
): InboxStatusFilter {
  if (source === "github") {
    if (filters.githubStatus) return filters.githubStatus;
    const legacyAny =
      filters.status.open || filters.status.draft || filters.status.closed || filters.status.merged;
    return legacyAny ? filters.status : DEFAULT_GITHUB_STATUS_FILTER;
  }
  return statusFilterForSource(filters.status, source);
}

export function statusFilterForSource(
  status: InboxStatusFilter,
  source?: InboxSource,
): InboxStatusFilter {
  if (!isTrackerSource(source)) return status;
  return {
    open: status.open,
    closed: status.closed,
    draft: false,
    merged: false,
  };
}

function filterStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
          ),
        ),
      ]
    : [];
}

/** Extra Jira dimensions; Assigned to me is counted by the shared toolbar. */
export function jiraActiveFilterCount(filters: InboxFilters): number {
  return (
    (!filters.assignedToMe && ((filters.jiraAssignees?.length ?? 0) > 0 || filters.jiraUnassigned)
      ? 1
      : 0) + ((filters.jiraStatuses?.length ?? 0) > 0 ? 1 : 0)
  );
}

export function jiraFilterOptions(
  items: readonly InboxItem[],
  hiddenProjectIds: readonly string[] = [],
) {
  const assignees = new Map<string, string>();
  const statuses = new Set<string>();
  for (const item of items) {
    if (item.provider !== "jira" || (item.teamId && hiddenProjectIds.includes(item.teamId)))
      continue;
    statuses.add(item.state);
    for (const person of item.assignees) {
      // Older native builds expose display names only; they cannot safely identify a JQL user.
      if (person.accountId) assignees.set(person.accountId, person.login);
    }
  }
  return {
    assignees: [...assignees]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    statuses: [...statuses]
      .sort((a, b) => a.localeCompare(b))
      .map((value) => ({ value, label: value })),
  };
}

export function filterInboxByJira(items: readonly InboxItem[], filters: InboxFilters): InboxItem[] {
  const assignees = new Set(filters.jiraAssignees ?? []);
  const statuses = new Set(filters.jiraStatuses ?? []);
  return items.filter((item) => {
    if (item.provider !== "jira") return true;
    if (statuses.size > 0 && !statuses.has(item.state)) return false;
    // currentUser() identity is resolved by Jira. Its OR union is already narrowed server-side.
    if (filters.assignedToMe || (assignees.size === 0 && !filters.jiraUnassigned)) return true;
    return (
      (filters.jiraUnassigned && item.assignees.length === 0) ||
      item.assignees.some((person) => person.accountId && assignees.has(person.accountId))
    );
  });
}

function isGithubInboxKind(value: unknown): value is InboxKind {
  return value === "issue" || value === "pr";
}

function isTimeFilter(value: unknown): value is InboxTimeFilter {
  return value === "all" || value === "today" || value === "7d" || value === "30d";
}
