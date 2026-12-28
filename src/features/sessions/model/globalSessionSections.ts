import type { SessionSummary } from "../data/sessionStore";
import { projectKey } from "../../../shared/lib/paths";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
import { isProjectlessCwd } from "./recentSessions";
import {
  GLOBAL_SESSION_GROUPINGS,
  type GlobalSessionListView,
  type SessionTimeFilter,
} from "./sessionFilters";
import { ACTION_LIFT_WINDOW_MS } from "./sessionStatusOrder";

/** Group key of projectless sessions when Last sessions groups by project. */
export const PROJECTLESS_GROUP_KEY = "~";

/**
 * One block of the All sessions list, in display order: Pinned first, then the view's groups
 * (projects with No project last, states, or current work and days), then Snoozed reminders and
 * the Settled shelf. The Inbox lists what needs the owner, Working, then the rest.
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
  /** Background-running or waiting sessions separated into the Working shelf in Inbox (no grouping) mode. */
  isWorking?: (session: SessionSummary) => boolean;
  /** Sessions with an active upcoming reminder separated into the Snoozed shelf. */
  isSnoozed?: (session: SessionSummary) => boolean;
  /** Action-priority comparator for Inbox and project rows and the current rows above the days. */
  sortActive?: (a: SessionSummary, b: SessionSummary) => number;
  /** Wall clock that decides Today and Yesterday when grouping by date. */
  now?: number;
};

/** What the paged catalog knows beyond the loaded rows: every group's size and age. */
export type GlobalSessionCatalogTotals = {
  projects: readonly { key: string; cwd: string; count: number; latestActivityAt: number }[];
  settledCount: number;
};

const activityAt = (session: SessionSummary) => session.lastActivityAt ?? session.updatedAt;

/** Date-grouping key of the rows that need the owner or still run. */
const CURRENT_GROUP_KEY = "current";
const DATE_GROUP_ORDER: readonly string[] = ["today", "yesterday", "older"];

const dateGroupOrder = (view: GlobalSessionListView): string[] => [
  CURRENT_GROUP_KEY,
  ...(view.sort === "oldest" ? [...DATE_GROUP_ORDER].reverse() : DATE_GROUP_ORDER),
];
const RUNNING_STATES: ReadonlySet<string> = new Set(["input", "retrying", "working", "waiting"]);
const PROBLEM_STATES: ReadonlySet<string> = new Set(["failed", "usage-limited", "interrupted"]);

/** Running, waiting for the owner, or a problem from the last three days: never buried or cut. */
export const isCurrentSession = (session: SessionSummary, state: string, now: number): boolean =>
  RUNNING_STATES.has(state) ||
  (PROBLEM_STATES.has(state) && now > 0 && activityAt(session) >= now - ACTION_LIFT_WINDOW_MS);

/**
 * Current work leads whatever its age; an old problem falls back to its day, as in the Inbox.
 * Grouped by status as well, the status already says what is current, so only the day counts.
 */
function dateGroupKey(
  session: SessionSummary,
  view: GlobalSessionListView,
  state: string,
  now: number,
): string {
  const at = activityAt(session);
  if (!view.groupBy.includes("state") && isCurrentSession(session, state, now))
    return CURRENT_GROUP_KEY;
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  if (at >= dayStart.getTime()) return "today";
  // Calendar days: a daylight-saving change makes yesterday 23 or 25 hours long.
  dayStart.setDate(dayStart.getDate() - 1);
  return at >= dayStart.getTime() ? "yesterday" : "older";
}

/** Approvals, then live work, lead when grouping by state; old problems and Idle never bury them. */
const STATE_GROUP_ORDER: readonly string[] = [
  "input",
  "retrying",
  "working",
  "waiting",
  "failed",
  "usage-limited",
  "interrupted",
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
 * Place of a row inside its section by the groupings after the first: rows sort by it, and rows
 * that share it form one block.
 */
export function globalSessionBlock(
  session: SessionSummary,
  view: GlobalSessionListView,
  state: string,
  now: number,
): number {
  const inner = view.groupBy.slice(1);
  const days = dateGroupOrder(view);
  return (
    (inner.includes("state") ? stateGroupRank(state) * days.length : 0) +
    (inner.includes("date") ? days.indexOf(dateGroupKey(session, view, state, now)) : 0)
  );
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
  const grouping = view.groupBy[0];
  const now = options?.now ?? 0;
  const pinned: SessionSummary[] = [];
  const working: SessionSummary[] = [];
  const reminders: SessionSummary[] = [];
  const settled: SessionSummary[] = [];
  const groups = new Map<string, SessionSummary[]>();
  const current = new Set<SessionSummary>();
  const leading = new Set<SessionSummary>();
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
    const running = options?.isWorking?.(session) === true;
    if (!grouping && running && !view.inlineWorking) {
      working.push(session);
      continue;
    }
    const state = stateOf(session);
    if (running || isCurrentSession(session, state, now)) current.add(session);
    if (current.has(session) || state === "done") leading.add(session);
    const key = !grouping
      ? leading.has(session)
        ? CURRENT_GROUP_KEY
        : ""
      : grouping === "state"
        ? state
        : grouping === "date"
          ? dateGroupKey(session, view, state, now)
          : isProjectlessCwd(session.cwd)
            ? PROJECTLESS_GROUP_KEY
            : projectKey(session.cwd);
    const group = groups.get(key);
    if (group) group.push(session);
    else groups.set(key, [session]);
  }
  const byStatus = options?.sortActive;
  if (byStatus && grouping !== "state") {
    // Oldest first still leads with live work; only the rows after it keep their age order.
    const leadingFirst = (a: SessionSummary, b: SessionSummary) =>
      leading.has(a) && leading.has(b)
        ? byStatus(a, b)
        : Number(leading.has(b)) - Number(leading.has(a));
    for (const [key, group] of groups)
      if (grouping !== "date" || key === CURRENT_GROUP_KEY)
        group.sort(view.sort === "newest" ? byStatus : leadingFirst);
  }
  if (view.groupBy.length > 1) {
    const block = (session: SessionSummary) =>
      globalSessionBlock(session, view, stateOf(session), now);
    for (const group of groups.values()) group.sort((a, b) => block(a) - block(b));
  }
  const totals = new Map(catalog?.projects.map((project) => [project.key, project]));
  let groupOrder = [...groups.keys()];
  if (grouping === "project" && catalog) {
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
  if (grouping === "state") {
    groupOrder.sort((a, b) => stateGroupRank(a) - stateGroupRank(b));
  }
  if (grouping === "date") groupOrder = dateGroupOrder(view).filter((key) => groups.has(key));
  if (grouping === "project") {
    const live = (key: string) => Number(groups.get(key)!.some((session) => current.has(session)));
    groupOrder.sort((a, b) => live(b) - live(a));
    groupOrder = groupOrder.filter((key) => key !== PROJECTLESS_GROUP_KEY);
    if (groups.has(PROJECTLESS_GROUP_KEY)) groupOrder.push(PROJECTLESS_GROUP_KEY);
  }
  const sections: GlobalSessionSection[] = [];
  if (pinned.length) sections.push({ kind: "pinned", sessions: pinned });
  if (!grouping) {
    // The rows after the Working section form their own block.
    groupOrder = [CURRENT_GROUP_KEY, ""].filter((key) => groups.has(key));
  }
  const workingSection: GlobalSessionSection[] = working.length
    ? [{ kind: "working", sessions: working }]
    : [];
  for (const key of groupOrder) {
    if (key === "") sections.push(...workingSection.splice(0));
    const group = groups.get(key)!;
    sections.push({
      kind: "group",
      key,
      sessions: group,
      total: Math.max(group.length, totals.get(key)?.count ?? 0),
      cwd: group[0]?.cwd ?? totals.get(key)?.cwd ?? key,
    });
  }
  sections.push(...workingSection);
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

/** Days, and status on request, list rows without headers: only Snoozed and Settled keep one. */
export const hidesHeaders = (view: GlobalSessionListView) =>
  view.groupBy[0] === "date" || (view.groupBy[0] === "state" && view.hideStateHeaders === true);

/** Collapse key of a section; null for rows listed without a header, which cannot collapse. */
export function globalSectionCollapseKey(
  section: GlobalSessionSection,
  view: GlobalSessionListView,
): string | null {
  if (hidesHeaders(view) && (section.kind === "pinned" || section.kind === "group")) return null;
  if (
    section.kind === "pinned" ||
    section.kind === "working" ||
    section.kind === "reminders" ||
    section.kind === "settled"
  )
    return section.kind;
  return view.groupBy.length ? `${view.groupBy[0]}:${section.key}` : null;
}

/** States that need no attention: their groups collapse completely. */
const QUIET_STATES: ReadonlySet<string> = new Set(["idle", "done", "draft"]);

/** Active, warning and failed groups keep their newest session in view while collapsed. */
function keepsNewestInView(section: GlobalSessionSection, view: GlobalSessionListView): boolean {
  if (section.kind === "group")
    return view.groupBy[0] === "state" && !QUIET_STATES.has(section.key);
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
  view: { groupBy: [], sort: "newest" },
  collapsed: [],
  scopedProjects: [],
};

export function parseGlobalSessionListPrefs(raw: string): GlobalSessionListPrefs {
  const value = JSON.parse(raw) as Partial<{
    view: Partial<GlobalSessionListView>;
    collapsed: unknown;
    scopedProjects: unknown;
  }> | null;
  const groupBy = value?.view?.groupBy;
  return {
    view: {
      groupBy: Array.isArray(groupBy)
        ? GLOBAL_SESSION_GROUPINGS.filter((grouping) => groupBy.includes(grouping))
        : [],
      sort: value?.view?.sort === "oldest" ? "oldest" : "newest",
      ...(value?.view?.hideStateHeaders === true ? { hideStateHeaders: true } : {}),
      ...(value?.view?.inlineWorking === true ? { inlineWorking: true } : {}),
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
