import { useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  SETTLED_INITIAL_COUNT,
  SETTLED_LOAD_MORE_COUNT,
  type CatalogSegmentKey,
} from "../../features/sessions/data/sessionCatalog";
import { Button } from "../../shared/ui/Button";
import { globalSessionKey } from "../../features/sessions/model/globalRecentSessions";
import {
  globalSectionCollapseKey,
  PROJECTLESS_GROUP_KEY,
  visibleGlobalSections,
  type GlobalSessionSection,
} from "../../features/sessions/model/globalSessionSections";
import type { GlobalSessionListView } from "../../features/sessions/model/sessionFilters";
import type { SessionRowStatusKind } from "../../features/sessions/ui/SessionRowStatus";
import {
  projectDisplayNameFrom,
  useProjectLabels,
} from "../../features/projects/model/projectNames";
import { useFormat, useT } from "../../shared/i18n";
import {
  Check,
  CircleAlert,
  Clock,
  Gauge,
  Moon,
  Pause,
  PenLine,
  RefreshCw,
  StandaloneChat,
  TriangleAlert,
} from "../../shared/ui/icons";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { WorkingIndicator } from "../../shared/ui/WorkingIndicator";
import { SessionGroupListRow } from "./SessionFolderListRows";
import { FolderRow } from "./SessionFolderRows";
import {
  SessionListWindow,
  type SessionListRow,
  type SessionListVirtualProps,
} from "./sessionListWindow";
import { useMinuteNow } from "../../shared/hooks/useMinuteNow";
import { SessionProjectIcon } from "../../features/projects/ui/useSessionProjectAppearance";
import styles from "./Sidebar.module.css";

/** Initial rows shown on the Settled shelf before the owner expands it. */
export const SETTLED_TAIL_INITIAL_COUNT = SETTLED_INITIAL_COUNT;
/** Number of settled rows revealed per "Show more" click. */
export const SETTLED_TAIL_STEP = SETTLED_LOAD_MORE_COUNT;
/** Smart per-project cap in All sessions: active + last 24h up to 10 (at least 3 if older). */
export const PROJECT_GROUP_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const PROJECT_GROUP_MAX_VISIBLE = 10;
export const PROJECT_GROUP_MIN_VISIBLE = 3;

export function selectProjectGroupSessions(
  sessions: readonly SessionSummary[],
  {
    now,
    busyIds,
    approvalIds,
    isActive,
    expanded,
  }: {
    now: number;
    busyIds: ReadonlySet<string>;
    approvalIds: ReadonlySet<string>;
    isActive: (session: SessionSummary) => boolean;
    expanded: boolean;
  },
): { visible: SessionSummary[]; hiddenCount: number; canCollapse: boolean } {
  const cutoff = now - PROJECT_GROUP_RECENT_WINDOW_MS;
  const kept = new Set<string>();
  const urgent: SessionSummary[] = [];
  const recent: SessionSummary[] = [];
  for (const session of sessions) {
    if (busyIds.has(session.id) || approvalIds.has(session.id) || isActive(session)) {
      urgent.push(session);
      kept.add(session.id);
    } else if ((session.updatedAt ?? session.createdAt ?? 0) >= cutoff) {
      recent.push(session);
    }
  }
  const budget = Math.max(0, PROJECT_GROUP_MAX_VISIBLE - urgent.length);
  for (const session of recent.slice(0, budget)) kept.add(session.id);
  const floor = Math.min(PROJECT_GROUP_MIN_VISIBLE, sessions.length);
  if (kept.size < floor) {
    for (const session of sessions) {
      if (kept.size >= floor) break;
      kept.add(session.id);
    }
  }
  const capped = sessions.filter((session) => kept.has(session.id));
  const hiddenWhenCapped = Math.max(0, sessions.length - capped.length);
  if (expanded || hiddenWhenCapped === 0) {
    return {
      visible: [...sessions],
      hiddenCount: 0,
      canCollapse: expanded && hiddenWhenCapped > 0,
    };
  }
  return {
    visible: capped,
    hiddenCount: hiddenWhenCapped,
    canCollapse: false,
  };
}

/**
 * Explicit tail control for the Settled shelf: reveals more settled sessions on demand and lets
 * the owner collapse back to the initial batch without auto-spinning loaders between projects.
 */
function SettledTailRow({
  virtual,
  cardFrame,
  status,
  remaining,
  canShowLess,
  onShowMore,
  onShowLess,
  onRetry,
}: {
  virtual: SessionListVirtualProps;
  cardFrame?: ReactNode;
  status: "idle" | "loading" | "done" | "error";
  remaining: number;
  canShowLess: boolean;
  onShowMore: () => void;
  onShowLess: () => void;
  onRetry: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const step = remaining > 0 ? Math.min(SETTLED_TAIL_STEP, remaining) : SETTLED_TAIL_STEP;
  return (
    <li {...virtual} data-session-list-settled-tail="">
      {cardFrame}
      <div className="flex min-h-8 items-center justify-center gap-1.5 px-2.5">
        {status === "error" ? (
          <Button variant="ghost" size="xs" onClick={onRetry}>
            {t("Retry")}
          </Button>
        ) : (
          <>
            {remaining > 0 || status === "loading" ? (
              <Button variant="ghost" size="xs" loading={status === "loading"} onClick={onShowMore}>
                {remaining > 0
                  ? t("Show {p0} more", { p0: format.formatNumber(step) })
                  : t("Show more")}
              </Button>
            ) : null}
            {canShowLess ? (
              <Button variant="ghost" size="xs" onClick={onShowLess}>
                {t("Show less")}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}

const stateLabels = (t: ReturnType<typeof useT>): Record<SessionRowStatusKind, string> => ({
  failed: t("Failed"),
  stopped: t("Stopped"),
  "usage-limited": t("Usage limit reached"),
  retrying: t("Retrying"),
  interrupted: t("Interrupted"),
  input: t("Needs approval"),
  working: t("Working"),
  waiting: t("Waiting"),
  opening: t("Loading sessions…"),
  done: t("Done"),
  draft: t("Draft"),
  idle: t("Idle"),
});

const STATE_ICONS: Record<SessionRowStatusKind, ReactNode> = {
  failed: <CircleAlert className="icon-sm" tone="danger" strokeWidth={1.5} />,
  stopped: <Pause className="icon-sm" strokeWidth={1.5} />,
  "usage-limited": <Gauge className="icon-sm" tone="warning" strokeWidth={1.5} />,
  retrying: <RefreshCw className="icon-sm" tone="warning" strokeWidth={1.5} />,
  interrupted: <CircleAlert className="icon-sm" tone="warning" strokeWidth={1.5} />,
  input: <TriangleAlert className="icon-sm" tone="warning" strokeWidth={1.5} />,
  working: <WorkingIndicator size="sm" />,
  waiting: <Clock className="icon-sm" strokeWidth={1.5} />,
  opening: <Clock className="icon-sm" strokeWidth={1.5} />,
  done: <Check className="icon-sm" tone="success" strokeWidth={1.5} />,
  draft: <PenLine className="icon-sm" tone="warning" strokeWidth={1.5} />,
  idle: <Moon className="icon-sm" strokeWidth={1.5} />,
};

/** Where a row sits, when that changes what it needs to say. */
export type GlobalSessionPlacement = {
  /** Inside a section card (grouped by status). */
  card: boolean;
  /** The one session a collapsed section keeps in view, on one line. */
  peek: boolean;
  /** The state the section header already names. */
  headerState?: SessionRowStatusKind;
};

type SessionRow = Extract<SessionListRow, { kind: "session" }> & {
  placement: GlobalSessionPlacement;
};
type GroupRow = Extract<SessionListRow, { kind: "group" }> & {
  collapseKey: string;
  label?: string;
  icon?: ReactNode;
};
type ProjectRow = {
  kind: "heading";
  key: string;
  label: string;
  /** Set on a collapsible project header. */
  project?: {
    cwd: string;
    collapseKey: string;
    collapsed: boolean;
    separated: boolean;
    sessions: SessionSummary[];
  };
  /** Set on the explicit Settled shelf tail control ("Show more" / "Show less"). */
  settledTail?: {
    remaining: number;
    loadedCount: number;
    canShowLess: boolean;
  };
  /** Set on a per-project group tail control ("Show N more" / "Show less"). */
  projectTail?: {
    collapseKey: string;
    hiddenCount: number;
    canCollapse: boolean;
  };
  /** Set under the session a collapsed section keeps in view: opens the section. */
  peekTail?: { collapseKey: string; hiddenCount: number; name: string };
};

/** Paged history behind the list: which segments have more rows, and how to fetch them. */
export type GlobalSessionPaging = {
  segment: (key: CatalogSegmentKey) => { status: "idle" | "loading" | "done" | "error" };
  loadMore: (key: CatalogSegmentKey) => void;
};
type GlobalRow = SessionRow | GroupRow | ProjectRow;

/** The slice of a section card a row covers. */
type SectionPart = { header: boolean; end: boolean; divided: boolean };

/**
 * One row's slice of its section card. The windowed rows are flat siblings, so each clips a frame
 * that runs past the edges it shares with its neighbours.
 */
function SectionCardFrame({ header, end }: SectionPart) {
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-x-0 bottom-0 -z-1 overflow-hidden ${header ? "top-2" : "top-0"}`}
    >
      <span
        {...surfaceAttributes(
          { frame: "pane", radius: "control", tone: header ? "neutral" : undefined },
          `absolute inset-x-0 ${header ? "top-0" : "-top-4"} ${end ? "bottom-0" : "-bottom-4"}`,
        )}
      />
    </span>
  );
}

/** Every session row the list shows, in order: the keyboard and selection order. */
export function globalSectionNavigationKeys(
  sections: readonly GlobalSessionSection[],
  view: GlobalSessionListView,
  isCollapsed: (key: string) => boolean,
  expandCollapsed: boolean,
): string[] {
  return visibleGlobalSections(sections, view, isCollapsed, expandCollapsed).flatMap(({ shown }) =>
    shown.map(globalSessionKey),
  );
}

/**
 * All sessions across projects: Pinned, active Inbox (or project/state groups), Working (Inbox
 * mode), Snoozed reminders and the Settled shelf with explicit "Show more" expansion.
 */
export function GlobalSessionListWindow({
  sections,
  scrollRef,
  isActive,
  renderSession,
  view,
  isCollapsed,
  expandCollapsed,
  onToggleCollapsed,
  busyIds,
  doneIds,
  approvalIds,
  stateOf,
  paging,
  onlySettled = false,
  settledCount,
  jumpHintsVisible = false,
  onNewProjectSession,
  onArchiveSettled,
  onDeleteSettled,
}: {
  sections: readonly GlobalSessionSection[];
  scrollRef: RefObject<HTMLDivElement | null>;
  isActive: (session: SessionSummary) => boolean;
  renderSession: (
    session: SessionSummary,
    active: boolean,
    inPinnedSection: boolean,
    projectGrouped: boolean,
    jumpHint: number | undefined,
    placement: GlobalSessionPlacement,
  ) => ReactNode;
  view: GlobalSessionListView;
  isCollapsed: (key: string) => boolean;
  /** Search shows the matches inside collapsed groups too. */
  expandCollapsed: boolean;
  onToggleCollapsed: (key: string) => void;
  busyIds: ReadonlySet<string>;
  doneIds: ReadonlySet<string>;
  approvalIds: ReadonlySet<string>;
  /** Each row's status; project headers mark failed, interrupted and draft rows from it. */
  stateOf?: (session: SessionSummary) => SessionRowStatusKind;
  /** Absent for a fully loaded list (tests, fixtures). */
  paging?: GlobalSessionPaging;
  /** The Settled filter is on: every listed session is settled. */
  onlySettled?: boolean;
  /** Full count of settled sessions known by the catalog when `onlySettled` is active. */
  settledCount?: number;
  /** True while the jump modifier (`Alt`) is held: displays `1`–`9` hints on the first 9 rows. */
  jumpHintsVisible?: boolean;
  /** Starts a new session directly inside the clicked project header. */
  onNewProjectSession?: (cwd: string) => void;
  /** The Settled shelf's menu: acts on the settled sessions the shelf has loaded. */
  onArchiveSettled?: (sessions: readonly SessionSummary[]) => void;
  /** Deletes after the owner's own confirmation, which names the exact count. */
  onDeleteSettled?: (sessions: readonly SessionSummary[]) => void;
}) {
  const t = useT();
  const format = useFormat();
  const now = useMinuteNow();
  const labels = useProjectLabels();
  // Kept independent of project scope filters so changing scope never collapses the Settled tail.
  const [settledLimit, setSettledLimit] = useState(SETTLED_TAIL_INITIAL_COUNT);
  const [expandedProjectGroups, setExpandedProjectGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const rows: GlobalRow[] = [];
  const settledStatus = paging ? paging.segment("settled").status : "done";
  const pushSettledTail = (
    loadedCount: number,
    shownCount: number,
    totalCount: number,
    allowShowLess: boolean,
  ) => {
    const remaining = Math.max(0, totalCount - shownCount);
    const hasMoreRemote = paging ? settledStatus !== "done" : false;
    const canShowLess =
      !expandCollapsed &&
      allowShowLess &&
      settledLimit > SETTLED_TAIL_INITIAL_COUNT &&
      loadedCount > SETTLED_TAIL_INITIAL_COUNT;
    if (remaining > 0 || hasMoreRemote || canShowLess || settledStatus === "error") {
      rows.push({
        kind: "heading",
        key: "tail:settled",
        label: "",
        settledTail: { remaining, loadedCount, canShowLess },
      });
    }
  };
  const visible = visibleGlobalSections(sections, view, isCollapsed, expandCollapsed);
  let onlySettledLoaded = 0;
  let onlySettledShown = 0;
  // Grouped by status, every section is a card.
  const cards = view.groupBy === "state";
  const cardStarts: number[] = [];
  visible.forEach(({ section, collapsed, shown }) => {
    // A project with no listed sessions has nothing to show.
    if (section.kind === "group" && !section.sessions.length) return;
    if (cards) cardStarts.push(rows.length);
    const groupSection = section.kind === "group" ? undefined : section.kind;
    const state =
      cards && section.kind === "group" ? (section.key as SessionRowStatusKind) : undefined;
    if (section.kind !== "group") {
      rows.push({
        kind: "group",
        key: `group:${section.kind}`,
        collapseKey: section.kind,
        entry:
          section.kind === "pinned"
            ? { kind: "pinned", collapsed, sessions: section.sessions, folders: [] }
            : section.kind === "working"
              ? { kind: "working", collapsed, sessions: section.sessions }
              : section.kind === "reminders"
                ? { kind: "reminders", collapsed, sessions: section.sessions }
                : { kind: "settled", collapsed, sessions: section.sessions },
      });
    } else if (view.groupBy === "project") {
      const projectless = section.key === PROJECTLESS_GROUP_KEY;
      rows.push({
        kind: "heading",
        key: JSON.stringify([view.groupBy, section.key]),
        label: projectless ? t("Standalone chats") : projectDisplayNameFrom(section.cwd, labels),
        project: {
          cwd: projectless ? "" : section.cwd,
          collapseKey: globalSectionCollapseKey(section, view)!,
          collapsed,
          separated: rows.length > 0,
          sessions: section.sessions,
        },
      });
    } else if (state) {
      rows.push({
        kind: "group",
        key: `group:state:${state}`,
        collapseKey: globalSectionCollapseKey(section, view)!,
        label: stateLabels(t)[state],
        icon: STATE_ICONS[state],
        entry: { kind: "state", collapsed, sessions: section.sessions },
      });
    }
    const projectCollapseKey =
      section.kind === "group" && view.groupBy === "project"
        ? globalSectionCollapseKey(section, view)
        : undefined;
    const projectCap =
      projectCollapseKey && !collapsed && !expandCollapsed && !onlySettled
        ? selectProjectGroupSessions(shown, {
            now,
            busyIds,
            approvalIds,
            isActive,
            expanded: expandedProjectGroups.has(projectCollapseKey),
          })
        : null;
    const displayRows = projectCap
      ? projectCap.visible
      : section.kind === "settled" && !expandCollapsed
        ? shown.slice(0, settledLimit)
        : onlySettled && section.kind === "group" && view.groupBy === "none" && !expandCollapsed
          ? shown.slice(0, settledLimit)
          : shown;
    if (onlySettled && section.kind === "group") {
      onlySettledLoaded += shown.length;
      onlySettledShown += displayRows.length;
    }
    displayRows.forEach((session, index) =>
      rows.push({
        kind: "session",
        key: globalSessionKey(session),
        session,
        section: groupSection ?? "ungrouped",
        depth: 0,
        groupSection,
        stripeAlt: !cards && index % 2 === 1,
        placement: {
          card: cards,
          peek: collapsed,
          headerState: state ?? (collapsed ? "working" : undefined),
        },
      }),
    );
    if (collapsed && shown.length && section.sessions.length > shown.length) {
      const collapseKey = globalSectionCollapseKey(section, view)!;
      rows.push({
        kind: "heading",
        key: `tail:peek:${collapseKey}`,
        label: "",
        peekTail: {
          collapseKey,
          hiddenCount: section.sessions.length - shown.length,
          name: state ? stateLabels(t)[state] : t("Working"),
        },
      });
    }
    if (collapsed || onlySettled) return;
    if (
      projectCap &&
      projectCollapseKey &&
      (projectCap.hiddenCount > 0 || projectCap.canCollapse)
    ) {
      rows.push({
        kind: "heading",
        key: `tail:project:${projectCollapseKey}`,
        label: "",
        projectTail: {
          collapseKey: projectCollapseKey,
          hiddenCount: projectCap.hiddenCount,
          canCollapse: projectCap.canCollapse,
        },
      });
    }
    if (section.kind === "settled") {
      pushSettledTail(
        shown.length,
        displayRows.length,
        Math.max(section.total, shown.length),
        true,
      );
    }
  });
  const cardParts = new Map<string, SectionPart>();
  cardStarts.forEach((start, index) => {
    const end = cardStarts[index + 1] ?? rows.length;
    for (let at = start; at < end; at += 1) {
      const row = rows[at];
      cardParts.set(row.key, {
        header: at === start,
        end: at === end - 1,
        divided: row.kind === "session",
      });
    }
  });
  // The Settled filter lists only settled sessions: expose the tail control at the bottom.
  if (onlySettled) {
    const total = Math.max(settledCount ?? 0, onlySettledLoaded);
    pushSettledTail(onlySettledLoaded, onlySettledShown, total, view.groupBy === "none");
  }
  const jumpHintByKey = new Map<string, number>();
  if (jumpHintsVisible) {
    let slot = 1;
    for (const row of rows) {
      if (row.kind !== "session") continue;
      jumpHintByKey.set(row.key, slot);
      slot += 1;
      if (slot > 9) break;
    }
  }
  const settledTotal = sections.find((section) => section.kind === "settled")?.total;
  const active = rows.find((row) => row.kind === "session" && isActive(row.session));
  return (
    <SessionListWindow
      rows={rows}
      scrollRef={scrollRef}
      activeKey={null}
      activeRowKey={active?.key ?? null}
      contiguous={cards}
      renderRow={(row, windowed) => {
        const part = cardParts.get(row.key);
        const virtual = part
          ? {
              ...windowed,
              ...surfaceAttributes(
                { separator: part.divided ? "pane-block" : undefined },
                `${windowed.className ?? "relative"} isolate ${part.header ? "pt-2" : ""}`,
              ),
            }
          : windowed;
        const cardFrame = part ? <SectionCardFrame {...part} /> : undefined;
        if (row.kind === "session") {
          const projectGrouped = view.groupBy === "project" && row.groupSection === undefined;
          const grouped = !cards && (projectGrouped || row.groupSection !== undefined);
          return (
            <li
              {...virtual}
              key={row.key}
              data-row-stripe={row.stripeAlt ? "session" : undefined}
              style={
                {
                  ...virtual.style,
                  "--session-row-indent": projectGrouped
                    ? "1.75rem"
                    : grouped
                      ? "1.375rem"
                      : undefined,
                } as CSSProperties
              }
            >
              {cardFrame}
              {renderSession(
                row.session,
                isActive(row.session),
                row.groupSection === "pinned" || row.groupSection === "reminders",
                view.groupBy === "project" && row.groupSection === undefined,
                jumpHintByKey.get(row.key),
                row.placement,
              )}
            </li>
          );
        }
        if (row.kind === "group") {
          const key = row.entry.kind;
          return (
            <SessionGroupListRow
              key={row.key}
              entry={row.entry}
              virtual={{ ...virtual, "data-global-section": row.collapseKey }}
              expanded={!row.entry.collapsed}
              busyIds={busyIds}
              doneIds={doneIds}
              approvalIds={approvalIds}
              reminderColor=""
              label={key === "reminders" ? t("Snoozed") : row.label}
              icon={row.icon}
              cardFrame={cardFrame}
              renderName={(name) => name}
              total={key === "settled" ? settledTotal : undefined}
              onArchiveAll={
                key === "settled" && onArchiveSettled
                  ? () => onArchiveSettled(row.entry.sessions)
                  : undefined
              }
              onDeleteAll={
                key === "settled" && onDeleteSettled
                  ? () => onDeleteSettled(row.entry.sessions)
                  : undefined
              }
              onToggle={() => onToggleCollapsed(row.collapseKey)}
            />
          );
        }
        if (row.settledTail) {
          const { remaining, loadedCount, canShowLess } = row.settledTail;
          return (
            <SettledTailRow
              key={row.key}
              virtual={virtual}
              cardFrame={cardFrame}
              status={settledStatus}
              remaining={remaining}
              canShowLess={canShowLess}
              onShowMore={() => {
                const next = settledLimit + SETTLED_TAIL_STEP;
                setSettledLimit(next);
                if (paging && settledStatus !== "done" && loadedCount < next)
                  paging.loadMore("settled");
              }}
              onShowLess={() => setSettledLimit(SETTLED_TAIL_INITIAL_COUNT)}
              onRetry={() => paging?.loadMore("settled")}
            />
          );
        }
        if (row.projectTail) {
          const { collapseKey, hiddenCount, canCollapse } = row.projectTail;
          return (
            <li {...virtual} key={row.key} data-global-project-tail={collapseKey}>
              <div className="flex min-h-7 items-center ps-6 pe-2">
                {hiddenCount > 0 ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      setExpandedProjectGroups((current) => {
                        const next = new Set(current);
                        next.add(collapseKey);
                        return next;
                      })
                    }
                  >
                    {t("Show {p0} more", { p0: format.formatNumber(hiddenCount) })}
                  </Button>
                ) : canCollapse ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      setExpandedProjectGroups((current) => {
                        const next = new Set(current);
                        next.delete(collapseKey);
                        return next;
                      })
                    }
                  >
                    {t("Show less")}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        }
        if (row.peekTail) {
          const { collapseKey, hiddenCount, name } = row.peekTail;
          const more = t("{p0} more", { p0: format.formatNumber(hiddenCount) });
          return (
            <li {...virtual} key={row.key} data-global-peek-tail={collapseKey}>
              {cardFrame}
              <div className="flex min-h-7 items-center ps-6 pe-2">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`${more}: ${name}`}
                  onClick={(event) => {
                    // This row leaves when the section opens; its header keeps the focus.
                    event.currentTarget
                      .closest("[data-session-list]")
                      ?.querySelector<HTMLElement>(
                        `[data-global-section="${collapseKey}"] [data-folder-row]`,
                      )
                      ?.focus();
                    onToggleCollapsed(collapseKey);
                  }}
                >
                  {more}
                </Button>
              </div>
            </li>
          );
        }
        const project = row.project;
        if (!project) return null;
        const states = new Set(stateOf ? project.sessions.map(stateOf) : []);
        return (
          <li
            {...virtual}
            key={row.key}
            data-global-project-group={project.collapseKey}
            data-section-collapsed={project.collapsed ? "" : undefined}
            data-project-group-separated={project.separated ? "" : undefined}
            className={`${virtual.className ?? "relative"} ${styles.projectGroup}`}
          >
            <div {...surfaceAttributes({ radius: "row" }, "overflow-hidden")}>
              <FolderRow
                folder={{ name: row.label }}
                sessions={project.sessions}
                showCount={false}
                issue={
                  states.has("failed")
                    ? "failed"
                    : states.has("usage-limited")
                      ? "usage-limited"
                      : states.has("interrupted")
                        ? "interrupted"
                        : undefined
                }
                draft={states.has("draft")}
                expanded={!project.collapsed}
                busy={project.sessions.some((session) => busyIds.has(session.id))}
                done={project.sessions.some((session) => doneIds.has(session.id))}
                needsApproval={project.sessions.some((session) => approvalIds.has(session.id))}
                groupIcon={
                  project.cwd ? (
                    <SessionProjectIcon cwd={project.cwd} size="md" />
                  ) : (
                    <StandaloneChat className="icon-md" />
                  )
                }
                onNewSession={
                  onNewProjectSession && project.cwd
                    ? () => onNewProjectSession(project.cwd)
                    : undefined
                }
                onToggle={() => onToggleCollapsed(project.collapseKey)}
              />
            </div>
          </li>
        );
      }}
    />
  );
}
