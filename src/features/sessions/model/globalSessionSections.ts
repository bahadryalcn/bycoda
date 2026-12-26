import type { SessionSummary } from "../data/sessionStore";
import { projectKey } from "../../../shared/lib/paths";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
import { isProjectlessCwd } from "./recentSessions";
import type { GlobalSessionListView, SessionTimeFilter } from "./sessionFilters";

/** Group key of projectless sessions when Last sessions groups by project. */
export const PROJECTLESS_GROUP_KEY = "~";

/**
 * One block of the All sessions list, in display order: Pinned first, then the view's active
 * groups (Inbox, projects with No project last, or states), then Working (Inbox mode), Snoozed
 * reminders and the Settled shelf.
 */
export type GlobalSessionSection =
  | { kind: "pinned"; sessions: SessionSummary[] }
  | {
      kind: "group";
      key: string;
      sessions: SessionSummary[];
      total: number;
      /** A stored path of the group's project, also when none of its rows is loaded yet. */
      cwd: string;
    }
  | { kind: "working"; sessions: SessionSummary[] }
  | { kind: "reminders"; sessions: SessionSummary[] }
  | { kind: "settled"; sessions: SessionSummary[]; total: number };

/** Optional lifecycle shelves and inbox ordering for All sessions. */
export type GlobalSessionSectionOptions = {
  /** Background-running or waiting sessions separated into the Working shelf in Inbox (`groupBy: "none"`) mode. */
  isWorking?: (session: SessionSummary) => boolean;
  /** Sessions with an active upcoming reminder separated into the Snoozed shelf. */
  isSnoozed?: (session: SessionSummary) => boolean;
  /** Action-priority comparator applied to active rows in Inbox (`groupBy: "none"`) newest-first mode. */
  sortActive?: (a: SessionSummary, b: SessionSummary) => number;
};

/** What the paged catalog knows beyond the loaded rows: every group's size and age. */
export type GlobalSessionCatalogTotals = {
  projects: readonly { key: string; cwd: string; count: number; latestActivityAt: number }[];
  settledCount: number;
};

const activityAt = (session: SessionSummary) => session.lastActivityAt ?? session.updatedAt;

/** Actionable states lead when grouping by state so Idle never buries active or draft work. */
const STATE_GROUP_ORDER: readonly string[] = [
  "input",
  "failed",
  "usage-limited",
  "retrying",
  "interrupted",
  "working",
  "waiting",
  "opening",
  "done",
  "draft",
  "stopped",
  "idle",
];

function stateGroupRank(state: string): number {
  const index = STATE_GROUP_ORDER.indexOf(state);
  return index === -1 ? STATE_GROUP_ORDER.length : index;
}

/**
 * Splits the listed sessions like the project list does: pinned sessions keep their own block
 * whatever their group or settle state, and settled sessions move to the shelf at the end.
 * Without `isSettled` (the Settled filter lists only settled sessions) there is no shelf.
 */
export function buildGlobalSessionSections(
  sessions: readonly SessionSummary[],
  view: GlobalSessionListView,
  stateOf: (session: SessionSummary) => string,
  isSettled?: (session: SessionSummary) => boolean,
  catalog?: GlobalSessionCatalogTotals,
  options?: GlobalSessionSectionOptions,
): GlobalSessionSection[] {
  const ordered =
    view.sort === "oldest"
      ? [...sessions].sort((a, b) => activityAt(a) - activityAt(b))
      : [...sessions];
  const pinned: SessionSummary[] = [];
  const working: SessionSummary[] = [];
  const reminders: SessionSummary[] = [];
  const settled: SessionSummary[] = [];
  const groups = new Map<string, SessionSummary[]>();
  for (const session of ordered) {
    if (session.pinned) {
      pinned.push(session);
      continue;
    }
    if (isSettled?.(session)) {
      settled.push(session);
      continue;
    }
    if (options?.isSnoozed?.(session)) {
      reminders.push(session);
      continue;
    }
    if (view.groupBy === "none" && options?.isWorking?.(session)) {
      working.push(session);
      continue;
    }
    const key =
      view.groupBy === "none"
        ? ""
        : view.groupBy === "state"
          ? stateOf(session)
          : isProjectlessCwd(session.cwd)
            ? PROJECTLESS_GROUP_KEY
            : projectKey(session.cwd);
    const group = groups.get(key);
    if (group) group.push(session);
    else groups.set(key, [session]);
  }
  if (view.groupBy === "none" && view.sort === "newest" && options?.sortActive) {
    const active = groups.get("");
    if (active) active.sort(options.sortActive);
  }
  const totals = new Map(catalog?.projects.map((project) => [project.key, project]));
  let groupOrder = [...groups.keys()];
  if (view.groupBy === "project" && catalog) {
    // Projects with unloaded history still get their header; the newest activity leads.
    for (const project of catalog.projects)
      if (!groups.has(project.key)) groups.set(project.key, []);
    const latest = (key: string) =>
      Math.max(
        totals.get(key)?.latestActivityAt ?? 0,
        ...groups.get(key)!.map((session) => activityAt(session)),
      );
    groupOrder = [...groups.keys()].sort((a, b) =>
      view.sort === "oldest" ? latest(a) - latest(b) : latest(b) - latest(a),
    );
  }
  if (view.groupBy === "state") {
    groupOrder.sort((a, b) => stateGroupRank(a) - stateGroupRank(b));
  }
  if (view.groupBy === "project") {
    groupOrder = groupOrder.filter((key) => key !== PROJECTLESS_GROUP_KEY);
    if (groups.has(PROJECTLESS_GROUP_KEY)) groupOrder.push(PROJECTLESS_GROUP_KEY);
  }
  const sections: GlobalSessionSection[] = [];
  if (pinned.length) sections.push({ kind: "pinned", sessions: pinned });
  for (const key of groupOrder) {
    const group = groups.get(key)!;
    sections.push({
      kind: "group",
      key,
      sessions: group,
      total: Math.max(group.length, totals.get(key)?.count ?? 0),
      cwd: group[0]?.cwd ?? totals.get(key)?.cwd ?? key,
    });
  }
  if (working.length) sections.push({ kind: "working", sessions: working });
  if (reminders.length) sections.push({ kind: "reminders", sessions: reminders });
  const settledTotal = Math.max(settled.length, isSettled ? (catalog?.settledCount ?? 0) : 0);
  if (settledTotal) sections.push({ kind: "settled", sessions: settled, total: settledTotal });
  return sections;
}

/** Filters rows to the chosen project scope keys; an empty scope keeps every row. */
export function filterSessionsByProjectScope(
  sessions: readonly SessionSummary[],
  scopedProjectKeys: ReadonlySet<string>,
): SessionSummary[] {
  if (!scopedProjectKeys.size) return [...sessions];
  return sessions.filter((session) => {
    const key = isProjectlessCwd(session.cwd) ? PROJECTLESS_GROUP_KEY : projectKey(session.cwd);
    return scopedProjectKeys.has(key);
  });
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The native query's lower activity bound for a time filter. Rounded down to the hour so the
 * minute clock never changes the query; the list's own filter trims the extra rows exactly.
 */
export function globalSessionQuerySince(time: SessionTimeFilter, now: number): number | undefined {
  if (time === "all") return undefined;
  if (time === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  const days = time === "7d" ? 7 : 30;
  return Math.floor((now - days * DAY_MS) / HOUR_MS) * HOUR_MS;
}

/** Collapse key of a section; only the ungrouped Inbox rows cannot collapse. */
export function globalSectionCollapseKey(
  section: GlobalSessionSection,
  view: GlobalSessionListView,
): string | null {
  if (
    section.kind === "pinned" ||
    section.kind === "working" ||
    section.kind === "reminders" ||
    section.kind === "settled"
  )
    return section.kind;
  return view.groupBy === "none" ? null : `${view.groupBy}:${section.key}`;
}

/** States that need no attention: their groups collapse completely. */
const QUIET_STATES: ReadonlySet<string> = new Set(["idle", "done", "draft"]);

/** Active, warning and failed groups keep their newest session in view while collapsed. */
function keepsNewestInView(section: GlobalSessionSection, view: GlobalSessionListView): boolean {
  if (section.kind === "group") return view.groupBy === "state" && !QUIET_STATES.has(section.key);
  return section.kind === "working";
}

const newestSession = (sessions: readonly SessionSummary[]) =>
  sessions.reduce((newest, session) =>
    activityAt(session) > activityAt(newest) ? session : newest,
  );

/**
 * The sessions a section shows. A collapsed section shows none, or its newest one when it needs
 * attention; search expands every section.
 */
export function visibleGlobalSections(
  sections: readonly GlobalSessionSection[],
  view: GlobalSessionListView,
  isCollapsed: (key: string) => boolean,
  expandCollapsed: boolean,
): { section: GlobalSessionSection; collapsed: boolean; shown: SessionSummary[] }[] {
  return sections.map((section) => {
    const key = globalSectionCollapseKey(section, view);
    const collapsed = !expandCollapsed && key !== null && isCollapsed(key);
    if (!collapsed) return { section, collapsed, shown: section.sessions };
    const peeks = section.sessions.length > 0 && keepsNewestInView(section, view);
    return { section, collapsed, shown: peeks ? [newestSession(section.sessions)] : [] };
  });
}

export type GlobalSessionListPrefs = {
  view: GlobalSessionListView;
  /** Collapse keys of built-in shelves and project groups; Settled shares the project lists' state. */
  collapsed: string[];
  /** Project keys (`projectKey(cwd)`) scoped in All sessions; empty includes every visible project. */
  scopedProjects: string[];
};

export const DEFAULT_GLOBAL_SESSION_LIST_PREFS: GlobalSessionListPrefs = {
  view: { groupBy: "none", sort: "newest" },
  collapsed: [],
  scopedProjects: [],
};

const GROUP_BY = new Set<GlobalSessionListView["groupBy"]>(["none", "project", "state"]);

export function parseGlobalSessionListPrefs(raw: string): GlobalSessionListPrefs {
  const value = JSON.parse(raw) as Partial<{
    view: Partial<GlobalSessionListView>;
    collapsed: unknown;
    scopedProjects: unknown;
  }> | null;
  const groupBy = value?.view?.groupBy;
  return {
    view: {
      groupBy: groupBy && GROUP_BY.has(groupBy) ? groupBy : "none",
      sort: value?.view?.sort === "oldest" ? "oldest" : "newest",
    },
    collapsed: Array.isArray(value?.collapsed)
      ? value.collapsed.filter((key): key is string => typeof key === "string")
      : [],
    scopedProjects: Array.isArray(value?.scopedProjects)
      ? [...new Set(value.scopedProjects.filter((key): key is string => typeof key === "string"))]
      : [],
  };
}

export const globalSessionListPrefs = createStoredSetting<GlobalSessionListPrefs>({
  key: "bycoda.lastSessionsList",
  fallback: DEFAULT_GLOBAL_SESSION_LIST_PREFS,
  parse: parseGlobalSessionListPrefs,
  serialize: (value) => JSON.stringify(value),
});
