import { useJiraBoardPan } from "../hooks/useJiraBoardPan";
import { useJiraDragEdgeScroll, type DragPoint } from "../hooks/useJiraDragEdgeScroll";
import { JiraBoardToolbar } from "./JiraBoardToolbar";
import { StatusText } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { LiveText } from "../../../shared/ui/LiveText";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { SkeletonBar } from "../../../shared/ui/Skeleton";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { ActionHost, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { BadgeList } from "../../../shared/ui/BadgeList";
import { InboxAvatar } from "./InboxPresentation";
import { CollectionFooter, ContinuousList } from "../../../shared/ui/ContinuousList";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ArrowDown, ArrowRight, ArrowUp, GripVertical } from "../../../shared/ui/icons";
import { Heading } from "../../../shared/ui/Heading";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import {
  announceDrag,
  setDropFeedback,
  setDropIndicator,
  setGrabbing,
  type DropPlacement,
} from "../../../shared/lib/drag";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import {
  columnTransitions,
  jiraBoardConfiguration,
  jiraBoardIssues,
  jiraBoardIssueFilters,
  jiraIssueTransitions,
  jiraErrorMessage,
  jiraMoveIssue,
  jiraTransitionIssue,
  listJiraBoards,
  rankAnchor,
  type JiraBoard,
  type JiraBoardConfiguration,
  type JiraBoardIssue,
  type JiraColumn,
} from "../model/jiraBoard";
import "./jira-board.css";
import type { Group, TransitionPick } from "./jiraBoardTypes";
import { JIRA_CHANGE_EVENT, readHiddenJiraProjectIds } from "../model/jira";
import { DEFAULT_INBOX_FILTERS, filterInboxByTime, type InboxFilters } from "../model/inboxFilters";
import type { ReactNode } from "react";
export function JiraBoardView({
  revision,
  onSelect,
  onChanged,
  onIssuesLoaded,
  onScopeChanged,
  selectedIssueId,
  filters = DEFAULT_INBOX_FILTERS,
  filterTrigger,
  canSummarize,
  renderWorkspace,
}: {
  revision: number;
  onSelect: (issue: JiraBoardIssue) => void;
  onChanged: () => void;
  onIssuesLoaded?: (issues: JiraBoardIssue[]) => void;
  onScopeChanged?: () => void;
  selectedIssueId?: string;
  filters?: InboxFilters;
  filterTrigger?: ReactNode;
  canSummarize?: (issue: JiraBoardIssue) => boolean;
  renderWorkspace?: (
    view: ReactNode,
    issues: JiraBoardIssue[],
    actions: { id: string; label: string; open: () => void }[],
  ) => ReactNode;
}) {
  useLocale();
  const [boards, setBoards] = useState<JiraBoard[]>([]);
  const [boardId, setBoardId] = useRetainedState("jira-board:id", 0);
  const [boardConfig, setBoardConfig] = useState<{
    boardId: number;
    value: JiraBoardConfiguration;
  } | null>(null);
  const configuration = boardConfig?.boardId === boardId ? boardConfig.value : null;
  const configurationCache = useRef<{ key: string; value: JiraBoardConfiguration } | null>(null);
  const [mode, setMode] = useRetainedState<"kanban" | "planning">(
    `jira-board:${boardId}:mode`,
    "kanban",
  );
  const [scope, setScope] = useRetainedState(`jira-board:${boardId}:scope`, "board");
  const [groups, setGroups] = useState<Group[]>([]);
  const [search, setSearch] = useRetainedState(`jira-board:${boardId}:search`, "");
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [issuesLoading, setIssuesLoading] = useState(true);
  const loading = catalogLoading || issuesLoading;
  const [busy, setBusy] = useState(false);
  const [readingTransitions, setReadingTransitions] = useState(false);
  const [readingGroup, setReadingGroup] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [permissionsRevision, setPermissionsRevision] = useState(0);
  const [backlogUnavailableBoardId, setBacklogUnavailableBoardId] = useState<number | null>(null);
  const [pick, setPick] = useState<TransitionPick | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [moveKey, setMoveKey] = useState<string | null>(null);
  const [moveAnchor, setMoveAnchor] = useState<HTMLElement | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const operation = useRef(false);
  const readOperation = useRef(false);
  const writeFailed = useRef(false);
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const scopeIdentity = useRef("");
  const issueFilterIdentity = useRef("");
  const selectedScopeIdentity = useRef("");
  const scopeChanged = useRef(onScopeChanged);
  scopeChanged.current = onScopeChanged;
  const dragged = useRef<string | null>(null);
  const captured = useRef<HTMLElement | null>(null);
  const announcedTarget = useRef("");
  const pointer = useRef<{ id: number; key: string; x: number; y: number; active: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);
  const pan = useJiraBoardPan();
  const dragScroll = useJiraDragEdgeScroll();
  const issuesLoaded = useRef(onIssuesLoaded);
  issuesLoaded.current = onIssuesLoaded;
  const isBacklogUnsupported = (group: Pick<Group, "id">, reason: unknown) =>
    group.id === "backlog" && /backlogs? (?:are|is) not supported/i.test(jiraErrorMessage(reason));
  /** Commits settled groups and reports their issues from the same place. */
  const commitGroups = (update: Group[] | ((old: Group[]) => Group[])) => {
    const next = typeof update === "function" ? update(groupsRef.current) : update;
    groupsRef.current = next;
    setGroups(next);
    issuesLoaded.current?.(next.flatMap((group) => group.issues));
  };
  const board = boards.find((b) => b.id === boardId);
  const issueFilters = jiraBoardIssueFilters(filters);
  const issueFilterKey = JSON.stringify(issueFilters ?? null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- invalidate board reads on Jira permission changes
  useEffect(() => {
    const changed = () => {
      generation.current++;
      setBoards([]);
      setBoardConfig(null);
      configurationCache.current = null;
      setGroups([]);
      setError(null);
      setNotice("");
      setPick(null);
      setMoveKey(null);
      setBacklogUnavailableBoardId(null);
      setExpanded(null);
      scopeChanged.current?.();
      issuesLoaded.current?.([]);
      setPermissionsRevision((value) => value + 1);
    };
    window.addEventListener(JIRA_CHANGE_EVENT, changed);
    return () => window.removeEventListener(JIRA_CHANGE_EVENT, changed);
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- release the drag cursor and scroll controller on unmount
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // An open drag must not leave its cursor, badge or target mark behind.
      if (dragged.current) setGrabbing(false);
      dragged.current = null;
      pointer.current = null;
    };
  }, []);
  const dragging = dragKey !== null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- bind window cancellation while a board drag is active
  useEffect(() => {
    if (!dragging) return;
    // Escape and losing the window end the drag the way a cancelled pointer does.
    const cancel = () => {
      dragScroll.stop();
      const p = pointer.current;
      if (!p) return;
      pointer.current = null;
      dragged.current = null;
      setDragKey(null);
      const element = captured.current;
      captured.current = null;
      try {
        if (element?.hasPointerCapture(p.id)) element.releasePointerCapture(p.id);
      } catch {
        /* already released */
      }
      if (!p.active) return;
      // The button is still down: its release must not count as a click on a card.
      suppressClick.current = true;
      window.addEventListener(
        "pointerup",
        () =>
          window.setTimeout(() => {
            suppressClick.current = false;
          }, 0),
        { once: true },
      );
      setGrabbing(false);
      announcedTarget.current = "";
      announceDrag(t("Drag cancelled"));
    };
    // Capture phase: the Inbox's window listener leaves the view on Escape, so the drag
    // must take (and mark) the key before it, whatever order the listeners registered in.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", cancel);
    };
  }, [dragging, dragScroll]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- refresh authorized Jira boards and cancel superseded reads
  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);
    void listJiraBoards()
      .then((next) => {
        if (cancelled) return;
        setBoards(next);
        setBoardId((old) => (next.some((b) => b.id === old) ? old : (next[0]?.id ?? 0)));
      })
      .catch((reason) => {
        if (!cancelled) {
          setError(jiraErrorMessage(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reload, revision, permissionsRevision]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keep Jira groups synchronized with the authorized board and sprint scope
  useEffect(() => {
    const request = ++generation.current;
    const identity = `${boardId}:${mode}:${scope}:${permissionsRevision}`;
    const changed = scopeIdentity.current !== identity;
    scopeIdentity.current = identity;
    const issueFiltersChanged = issueFilterIdentity.current !== issueFilterKey;
    issueFilterIdentity.current = issueFilterKey;
    const selectedIdentity = `${boardId}:${scope}:${permissionsRevision}`;
    if (selectedScopeIdentity.current !== selectedIdentity) {
      selectedScopeIdentity.current = selectedIdentity;
      scopeChanged.current?.();
    }
    const previous = changed || issueFiltersChanged ? [] : groupsRef.current;
    if (issueFiltersChanged && !changed) commitGroups([]);
    if (changed) {
      setGroups([]);
      setExpanded(null);
    }
    // A retained board ID can only read issues after the current catalogue authorizes it.
    if (!board) {
      setBoardConfig(null);
      commitGroups([]);
      setIssuesLoading(false);
      return;
    }
    const keepWriteError = writeFailed.current;
    writeFailed.current = false;
    if (operation.current) return;
    setIssuesLoading(true);
    // The reload that follows a failed write must not hide why the write failed.
    if (!keepWriteError) setError(null);
    if (!changed) setGroups((old) => old.map((group) => ({ ...group, stale: true })));
    setPick(null);
    setMoveKey(null);
    dragScroll.stop();
    pointer.current = null;
    if (dragged.current) setGrabbing(false);
    dragged.current = null;
    setDragKey(null);
    setBacklogUnavailableBoardId((current) => (current === boardId ? current : null));
    let committed = false;
    void (async () => {
      const key = `${boardId}:${permissionsRevision}:${reload}:${revision}`;
      const cached = configurationCache.current;
      const config = cached?.key === key ? cached.value : await jiraBoardConfiguration(boardId);
      if (request !== generation.current) return;
      configurationCache.current = { key, value: config };
      setBoardConfig({ boardId, value: config });
      const selected = config.sprints.find((s) => `sprint:${s.id}` === scope);
      const actualScope = scope === "backlog" ? "backlog" : selected ? scope : "board";
      if (actualScope !== scope) {
        setScope(actualScope);
        return;
      }
      const definitions: Pick<Group, "id" | "name" | "scope" | "state" | "goal">[] =
        mode === "planning"
          ? [
              ...(board?.kind === "kanban"
                ? [{ id: "board", name: t("Board"), scope: { scope: "board" as const } }]
                : []),
              ...config.sprints
                .filter((s) => s.state === "active")
                .concat(config.sprints.filter((s) => s.state === "future"))
                .map((s) => ({
                  id: `sprint:${s.id}`,
                  name: s.name,
                  state: s.state,
                  goal: s.goal,
                  scope: { scope: "sprint" as const, sprintId: s.id },
                })),
              { id: "backlog", name: t("Backlog"), scope: { scope: "backlog" } },
            ]
          : [
              {
                id: actualScope,
                name: "",
                scope: {
                  scope: selected ? "sprint" : (actualScope as "board" | "backlog"),
                  ...(selected ? { sprintId: selected.id } : {}),
                },
              },
            ];
      const pending = definitions.map((definition): Group => {
        const old = previous.find((group) => group.id === definition.id);
        return {
          ...definition,
          issues: old?.issues ?? [],
          token: old?.token ?? null,
          loaded: old?.loaded ?? false,
          pages: old?.pages ?? 0,
          cursors: old?.cursors,
          stale: !!old?.loaded,
          verifiedAt: old?.verifiedAt,
        };
      });
      commitGroups(pending);
      committed = true;
      // Keep reads bounded while publishing each open group as soon as its requested pages settle.
      for (const [index, group] of pending.entries()) {
        const open =
          mode === "kanban" || (!changed && expanded ? expanded.includes(group.id) : index === 0);
        if (!open) continue;
        let refreshed: Group | null;
        try {
          refreshed = await readDepth(group, Math.max(group.pages, 1));
          if (group.id === "backlog") {
            setBacklogUnavailableBoardId((current) => (current === boardId ? null : current));
          }
        } catch (reason) {
          if (request !== generation.current) return;
          if (isBacklogUnsupported(group, reason)) {
            setBacklogUnavailableBoardId(boardId);
            if (mode === "kanban") {
              setScope("board");
              return;
            }
            refreshed = null;
            if (definitions.length === 1) {
              const fallback = {
                id: "board",
                name: t("Board"),
                scope: { scope: "board" as const },
              };
              refreshed = await readDepth(fallback, 1);
            }
          } else {
            refreshed = { ...group, error: jiraErrorMessage(reason) };
          }
        }
        if (request !== generation.current) return;
        commitGroups((current) =>
          current.flatMap((entry) =>
            entry.id === group.id ? (refreshed ? [refreshed] : []) : [entry],
          ),
        );
      }
    })()
      .catch((reason) => {
        if (request === generation.current) setError(jiraErrorMessage(reason));
      })
      .finally(() => {
        if (request !== generation.current) return;
        setIssuesLoading(false);
        // A read that ended without committing still releases the loading hold.
        if (!committed) issuesLoaded.current?.(groupsRef.current.flatMap((group) => group.issues));
      });
    return () => {
      generation.current++;
    };
  }, [
    boardId,
    board?.kind,
    mode,
    scope,
    reload,
    revision,
    permissionsRevision,
    issueFilterKey,
    dragScroll,
  ]);

  async function readDepth(
    definition: Pick<Group, "id" | "name" | "scope" | "state" | "goal">,
    pages: number,
  ): Promise<Group> {
    const expectedGeneration = generation.current;
    const issues: JiraBoardIssue[] = [];
    const known = new Set<string>();
    let token: string | null = null;
    let count = 0;
    let autoPaused = false;
    const cursors = new Set<string>();
    do {
      const page = await jiraBoardIssues(
        boardId,
        definition.scope,
        token ?? undefined,
        issueFilters,
      );
      if (generation.current !== expectedGeneration || !mounted.current)
        throw new Error("Stale Jira read");
      count++;
      for (const issue of page.issues) {
        if (!known.has(issue.id)) {
          known.add(issue.id);
          issues.push(issue);
        }
      }
      if (page.nextPageToken && (page.nextPageToken === token || cursors.has(page.nextPageToken)))
        throw new Error(t("Jira pagination did not advance."));
      token = page.nextPageToken;
      autoPaused = page.issues.length === 0;
      if (token) cursors.add(token);
      // An empty filtered page must never start a cursor-draining loop.
      if (!page.issues.length) break;
    } while (token && count < pages);
    return {
      ...definition,
      issues,
      token,
      loaded: true,
      stale: false,
      error: undefined,
      verifiedAt: Date.now(),
      pages: count,
      cursors: [...cursors],
      autoPaused,
    };
  }

  const allIssues = Array.from(
    new Map(groups.flatMap((g) => g.issues).map((issue) => [issue.id, issue])).values(),
  );
  const visible = (issues: JiraBoardIssue[]) => {
    const query = search.trim().toLocaleLowerCase();
    const dated =
      filters.time === "all" ? issues : filterInboxByTime(issues, filters.time, Date.now());
    return query
      ? dated.filter((issue) =>
          `${issue.identifier} ${issue.title} ${issue.assignees.map((a) => a.login).join(" ")}`
            .toLocaleLowerCase()
            .includes(query),
        )
      : dated;
  };
  const narrowed = !!(search.trim() || issueFilters || filters.time !== "all");
  const locked = busy || loading || readingGroup !== null || pick !== null;
  const canRank =
    configuration?.rankFieldId != null &&
    !narrowed &&
    !groups.some((g) => g.token || !g.loaded || g.stale || g.error) &&
    // An unreadable saved scope disables ranking rather than assuming nothing is hidden.
    readHiddenJiraProjectIds()?.length === 0;

  const rankHint =
    !canRank && configuration?.rankFieldId != null
      ? narrowed
        ? t("Ranking is disabled while filtering. Status and sprint moves remain available.")
        : (readHiddenJiraProjectIds()?.length ?? 1)
          ? t("Ranking is unavailable while projects are hidden.")
          : t("Ranking is unavailable until all board groups and pages are loaded and current.")
      : undefined;
  const pendingText = readingTransitions ? t("Loading…") : busy ? t("Saving to Jira…") : undefined;
  const activity = pendingText ? undefined : notice;

  async function mutate(action: () => Promise<void>) {
    if (operation.current || readOperation.current) return;
    operation.current = true;
    const request = generation.current;
    setBusy(true);
    setError(null);
    setNotice("");
    setPick(null);
    setMoveKey(null);
    writeFailed.current = false;
    try {
      await action();
      if (generation.current === request) setNotice(t("Saved to Jira"));
    } catch (reason) {
      if (generation.current === request) {
        writeFailed.current = true;
        setError(jiraErrorMessage(reason));
      }
    } finally {
      operation.current = false;
      if (mounted.current) {
        setBusy(false);
        setReload((value) => value + 1);
        onChanged();
      }
    }
  }

  async function transition(
    issue: JiraBoardIssue,
    transitionId: string,
    anchor: TransitionPick["anchor"],
  ) {
    await mutate(async () => {
      await jiraTransitionIssue(issue.identifier, transitionId);
      if (anchor.beforeKey || anchor.afterKey) {
        try {
          await jiraMoveIssue(boardId, issue.identifier, { target: "rank", ...anchor });
        } catch (reason) {
          throw new Error(
            `${t("Status changed, but ranking failed.")} ${jiraErrorMessage(reason)}`,
          );
        }
      }
    });
  }

  async function dropColumn(
    issue: JiraBoardIssue,
    column: JiraColumn,
    items: JiraBoardIssue[],
    beforeKey?: string,
  ) {
    if (locked || column.statusIds.length === 0 || beforeKey === issue.identifier) return;
    const anchor = canRank ? rankAnchor(items, issue.identifier, beforeKey) : {};
    if (column.statusIds.includes(issue.statusId)) {
      if (anchor.beforeKey || anchor.afterKey)
        await mutate(() => jiraMoveIssue(boardId, issue.identifier, { target: "rank", ...anchor }));
      return;
    }
    const request = generation.current;
    operation.current = true;
    setBusy(true);
    setReadingTransitions(true);
    setError(null);
    try {
      const choices = columnTransitions(await jiraIssueTransitions(issue.identifier), column);
      if (request !== generation.current) return;
      // Keep the exact Jira workflow action explicit when several lead to a column.
      operation.current = false;
      setBusy(false);
      setReadingTransitions(false);
      const available = choices.filter((c) => !c.requiresFields);
      if (choices.length === 1 && available.length === 1)
        await transition(issue, available[0].id, anchor);
      else setPick({ issue, choices, anchor });
    } catch (reason) {
      if (request === generation.current) setError(jiraErrorMessage(reason));
    } finally {
      operation.current = false;
      if (mounted.current) {
        setBusy(false);
        setReadingTransitions(false);
      }
    }
  }

  async function dropGroup(issue: JiraBoardIssue, group: Group, beforeKey?: string) {
    if (locked || beforeKey === issue.identifier) return;
    const source = groups.find((g) => g.issues.some((i) => i.identifier === issue.identifier));
    const anchor = canRank ? rankAnchor(group.issues, issue.identifier, beforeKey) : {};
    if (source?.id === group.id && !anchor.beforeKey && !anchor.afterKey) return;
    await mutate(() =>
      jiraMoveIssue(boardId, issue.identifier, {
        target: source?.id === group.id ? "rank" : group.scope.scope,
        sprintId: group.scope.sprintId,
        ...anchor,
      }),
    );
  }

  /** Release effect and mark target, matching dropColumn/dropGroup rules including no-op drops. */
  function dropPreview(
    issue: JiraBoardIssue,
    zone: HTMLElement,
  ): { label: string; element: HTMLElement; placement: DropPlacement } | null {
    const before = zone.dataset.jiraBefore;
    if (before === issue.identifier) return null;
    const container = zone.closest<HTMLElement>(".jira-board-column, .jira-board-sprint") ?? zone;
    let name: string;
    let same: boolean;
    if (mode === "kanban") {
      const column =
        zone.dataset.jiraColumn === undefined
          ? undefined
          : configuration?.columns[Number(zone.dataset.jiraColumn)];
      if (!column) return null;
      if (column.statusIds.length === 0)
        return {
          label: t("No statuses mapped to this column."),
          element: container,
          placement: "blocked",
        };
      name = column.name;
      same = column.statusIds.includes(issue.statusId);
    } else {
      const group = groupsRef.current.find((g) => g.id === zone.dataset.jiraGroup);
      if (!group) return null;
      name = group.name;
      same = group.issues.some((i) => i.identifier === issue.identifier);
    }
    if (same && !canRank)
      return {
        label: t("Already in {p0}", { p0: name }),
        element: container,
        placement: "blocked",
      };
    const label = same ? t("Reorder in {p0}", { p0: name }) : t("Move to {p0}", { p0: name });
    // Ranking lands before the card under the pointer; otherwise the whole column or sprint receives.
    return before !== undefined && canRank
      ? { label, element: zone, placement: "before" }
      : { label, element: container, placement: "inside" };
  }

  function showDropTarget(key: string, zone: HTMLElement | null, at: DragPoint) {
    const issue = allIssues.find((i) => i.identifier === key);
    const preview = issue && zone ? dropPreview(issue, zone) : null;
    // The badge always names the dragged issue; with no valid target it says where to drop.
    const label =
      preview?.label ??
      (mode === "kanban" ? t("Drop on a column") : t("Drop on a sprint or the backlog"));
    setDropFeedback(preview?.placement === "blocked" ? "blocked" : "move", at, label, key);
    setDropIndicator(preview?.element ?? null, preview?.placement ?? null);
    if (preview && preview.label !== announcedTarget.current) {
      announcedTarget.current = preview.label;
      announceDrag(preview.label);
    }
  }

  function pointerStart(event: PointerEvent<HTMLElement>, issue: JiraBoardIssue) {
    if (locked || event.button !== 0 || !(event.target instanceof Element)) return;
    const handle = event.target.closest("[data-jira-drag-handle]");
    if (event.pointerType === "touch" && !handle) return;
    const control = event.target.closest("button, input, select, a");
    if (control && !handle && !control.classList.contains("jira-board-card-open")) return;
    pointer.current = {
      id: event.pointerId,
      key: issue.identifier,
      x: event.clientX,
      y: event.clientY,
      active: false,
    };
  }

  function pointerMove(event: PointerEvent<HTMLElement>) {
    const p = pointer.current;
    if (!p || p.id !== event.pointerId || locked) return;
    if (!p.active && Math.hypot(event.clientX - p.x, event.clientY - p.y) < 6) return;
    if (!p.active) {
      event.currentTarget.setPointerCapture(event.pointerId);
      captured.current = event.currentTarget;
      setGrabbing(true);
      announceDrag(t("Picked up {p0}. Escape cancels.", { p0: p.key }));
    }
    p.active = true;
    dragged.current = p.key;
    setDragKey(p.key);
    setNotice("");
    event.preventDefault();
    // Target tracking and edge auto-scroll run on one frame loop, so a held pointer keeps scrolling.
    dragScroll.track(
      { clientX: event.clientX, clientY: event.clientY },
      event.currentTarget,
      (zone, at) => showDropTarget(p.key, zone, at),
    );
  }

  function pointerEnd(event: PointerEvent<HTMLElement>, cancelled = false) {
    const p = pointer.current;
    if (!p || p.id !== event.pointerId) return;
    dragScroll.stop();
    pointer.current = null;
    dragged.current = null;
    captured.current = null;
    setDragKey(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (!p.active) return;
    // Clears the cursor, the badge and the target mark whether the drop is accepted or not.
    setGrabbing(false);
    announcedTarget.current = "";
    if (cancelled) announceDrag(t("Drag cancelled"));
    event.preventDefault();
    suppressClick.current = true;
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
    if (cancelled || locked) return;
    const zone = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-jira-drop]");
    const group = groups.find((g) => g.id === zone?.dataset.jiraGroup);
    const issue = allIssues.find((i) => i.identifier === p.key);
    if (!group || !issue || !zone) return;
    const before = zone.dataset.jiraBefore;
    const column =
      zone.dataset.jiraColumn === undefined
        ? undefined
        : configuration?.columns[Number(zone.dataset.jiraColumn)];
    if (mode === "kanban") {
      if (column)
        void dropColumn(
          issue,
          column,
          group.issues.filter((i) => column.statusIds.includes(i.statusId)),
          before,
        );
    } else void dropGroup(issue, group, before);
  }

  function card(
    issue: JiraBoardIssue,
    group: Group,
    ordered: JiraBoardIssue[],
    position: number,
    column?: JiraColumn,
  ) {
    const id = `${group.id}:${column?.name ?? ""}:${issue.identifier}`;
    const destinations =
      mode === "kanban"
        ? (configuration?.columns ?? []).filter(
            (c) => c.statusIds.length > 0 && !c.statusIds.includes(issue.statusId),
          )
        : groups.filter((g) => g.id !== group.id);
    const items: DropdownMenuItem[] = destinations.map((target, index) => ({
      kind: "item",
      id: `destination:${index}`,
      label: target.name,
      icon: <ArrowRight className="icon-sm" strokeWidth={1.5} />,
    }));
    if (canRank && position > 0)
      items.push({
        kind: "item",
        id: "earlier",
        label: t("Rank earlier"),
        icon: <ArrowUp className="icon-sm" strokeWidth={1.5} />,
      });
    if (canRank && position >= 0 && position < ordered.length - 1)
      items.push({
        kind: "item",
        id: "later",
        label: t("Rank later"),
        icon: <ArrowDown className="icon-sm" strokeWidth={1.5} />,
      });
    return (
      <ActionHost
        as="article"
        variant="row"
        selected={issue.id === selectedIssueId}
        key={issue.identifier}
        {...surfaceAttributes(
          { variant: "card", frame: "card", radius: "row" },
          "jira-board-card flex flex-col items-stretch gap-1 p-2",
        )}
        data-dragging={dragKey === issue.identifier || undefined}
        data-jira-drop={id}
        data-jira-group={group.id}
        data-jira-column={column ? configuration?.columns.indexOf(column) : undefined}
        data-jira-before={issue.identifier}
        onPointerDown={(event) => pointerStart(event, issue)}
        onPointerMove={pointerMove}
        onPointerUp={(event) => pointerEnd(event)}
        onPointerCancel={(event) => pointerEnd(event, true)}
        onLostPointerCapture={(event) => pointerEnd(event, true)}
        onDragStart={(e) => e.preventDefault()}
      >
        <Button
          variant="item"
          align="start"
          layout="stacked"
          className="jira-board-card-open min-w-0 w-full"
          type="button"
          onClick={() => {
            if (!suppressClick.current) onSelect(issue);
          }}
        >
          <Heading
            as="div"
            size="item"
            lines={3}
            tone="inherit"
            className="break-words [overflow-wrap:anywhere]"
          >
            {issue.title}
          </Heading>
          <Text size="caption" tone="secondary">
            {issue.identifier}
            {/* A kanban column is already the status; only backlog and sprint rows name it. */}
            {column ? null : (
              <>
                {" "}
                <StatusText
                  tone={
                    issue.stateType === "done"
                      ? "done"
                      : issue.stateType === "indeterminate"
                        ? "running"
                        : "idle"
                  }
                >
                  {issue.state === issue.state.toUpperCase()
                    ? issue.state.charAt(0) + issue.state.slice(1).toLowerCase()
                    : issue.state}
                </StatusText>
              </>
            )}
          </Text>
        </Button>
        <div className="flex min-w-0 items-center gap-1">
          <Text
            as="div"
            size="caption"
            tone="secondary"
            className="flex min-w-0 flex-1 items-center gap-1.5"
          >
            {issue.assignees.length === 0 ? <span>{t("Unassigned")}</span> : null}
            {issue.assignees.length > 0 ? (
              <BadgeList
                label={t("Assignees")}
                size="xs"
                max={1}
                items={issue.assignees.map((assignee, index) => ({
                  id: `${index}:${assignee.login}`,
                  label: assignee.login,
                  icon: (
                    <InboxAvatar name={assignee.login} avatarUrl={assignee.avatarUrl} size={16} />
                  ),
                }))}
                className="min-w-0"
              />
            ) : null}
          </Text>
          <Button
            variant="ghost"
            iconOnly
            label={t("Drag {p0}", { p0: issue.identifier })}
            disabled={locked}
            disabledReason={t("Wait for the board to finish updating.")}
            motion="none"
            tooltip={rankHint}
            data-jira-drag-handle=""
            className="jira-board-drag-handle shrink-0"
          >
            <GripVertical className="icon-sm" aria-hidden="true" />
          </Button>
          <InlineMoreAction
            reveal="always"
            disabled={locked || items.length === 0}
            label={t("Move {p0}", { p0: issue.identifier })}
            expanded={moveKey === id}
            onOpen={(anchor) => {
              setMoveKey(moveKey === id ? null : id);
              setMoveAnchor(anchor);
            }}
          />
        </div>

        {moveKey === id && moveAnchor ? (
          <DropdownMenu
            anchor={moveAnchor}
            label={t("Move {p0}", { p0: issue.identifier })}
            items={items}
            onClose={() => setMoveKey(null)}
            onPick={(value) => {
              setMoveKey(null);
              if (value.startsWith("destination:")) {
                const target = destinations[Number(value.split(":")[1])];
                if (!target) return;
                if ("statusIds" in target)
                  void dropColumn(
                    issue,
                    target,
                    group.issues.filter((i) => target.statusIds.includes(i.statusId)),
                  );
                else void dropGroup(issue, target);
              } else {
                const anchor =
                  value === "earlier"
                    ? { beforeKey: ordered[position - 1]?.identifier }
                    : { afterKey: ordered[position + 1]?.identifier };
                if (canRank)
                  void mutate(() =>
                    jiraMoveIssue(boardId, issue.identifier, { target: "rank", ...anchor }),
                  );
              }
            }}
          />
        ) : null}
      </ActionHost>
    );
  }

  async function loadMore(group: Group, first = false) {
    if ((!group.token && !first) || operation.current || readOperation.current || loading) return;
    readOperation.current = true;
    setReadingGroup(group.id);
    const request = generation.current;
    try {
      const fresh = first ? await readDepth(group, Math.max(group.pages, 1)) : null;
      const page = fresh
        ? null
        : await jiraBoardIssues(boardId, group.scope, group.token!, issueFilters);
      if (request !== generation.current) return;
      if (
        page?.nextPageToken &&
        (page.nextPageToken === group.token || group.cursors?.includes(page.nextPageToken))
      )
        throw new Error(t("Jira pagination did not advance."));
      if (group.id === "backlog") {
        setBacklogUnavailableBoardId((current) => (current === boardId ? null : current));
      }
      commitGroups((old) =>
        old.map((g) => {
          if (g.id !== group.id) return g;
          if (fresh) return fresh;
          const known = new Set(g.issues.map((i) => i.id));
          return {
            ...g,
            issues: [...g.issues, ...page!.issues.filter((i) => !known.has(i.id))],
            token: page!.nextPageToken,
            pages: g.pages + 1,
            error: undefined,
            cursors: [...(g.cursors ?? []), ...(page!.nextPageToken ? [page!.nextPageToken] : [])],
            autoPaused: page!.issues.length === 0,
          };
        }),
      );
    } catch (reason) {
      if (request === generation.current) {
        // A board without backlog support is a capability note, not a failed read.
        const backlogUnsupported = isBacklogUnsupported(group, reason);
        if (backlogUnsupported) {
          setBacklogUnavailableBoardId(boardId);
          if (mode === "kanban") {
            setScope("board");
            return;
          }
        }
        commitGroups((old) =>
          old.map((g) =>
            g.id !== group.id
              ? g
              : backlogUnsupported
                ? { ...g, issues: [], token: null, loaded: true, stale: false, error: undefined }
                : { ...g, error: jiraErrorMessage(reason), autoPaused: true },
          ),
        );
      }
    } finally {
      readOperation.current = false;
      if (mounted.current) setReadingGroup(null);
    }
  }

  function continueNearEnd(event: React.UIEvent<HTMLDivElement>) {
    const target = event.target as Element;
    const list = target.closest<HTMLElement>("[data-continuous-list]");
    if (mode === "kanban" && !list) return;
    const element = list ?? event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight > 120) return;
    const groupId = target.closest<HTMLElement>("[data-jira-group]")?.dataset.jiraGroup;
    const group =
      groupsRef.current.find((item) => item.id === groupId) ??
      (mode === "kanban" ? groupsRef.current[0] : undefined);
    if (group?.token && !group.error && !group.stale && !group.autoPaused) void loadMore(group);
  }

  function continueOnWheel(event: React.WheelEvent<HTMLDivElement>) {
    if (!event.shiftKey && event.deltaY > Math.abs(event.deltaX)) continueNearEnd(event);
  }

  function groupRecovery(group: Group) {
    // A Kanban view has one unnamed group: the notice names the board instead.
    const source = group.name || board?.name || t("Board");
    return (
      <div className="flex flex-wrap items-center gap-2 py-2">
        {group.stale && group.issues.length && !loading && readingGroup !== group.id ? (
          <Text as="p" size="caption" tone="secondary" className="w-full">
            {t("Showing last loaded {p0}. Updates have not been verified.", { p0: source })}
            {group.verifiedAt ? (
              <>
                {" "}
                <InfoTooltip>
                  {t("Last verified {p0}", {
                    p0: formatDate(group.verifiedAt, { dateStyle: "medium", timeStyle: "short" }),
                  })}
                </InfoTooltip>
              </>
            ) : null}
          </Text>
        ) : null}
        {group.error ? (
          <div className="min-w-0 flex-1">
            <ErrorNotice title={t("Could not load these issues.")} detail={group.error} />
          </div>
        ) : null}
        {group.stale ||
        group.error ||
        group.token ||
        (!group.loaded && !loading && readingGroup !== group.id) ? (
          <CollectionFooter
            standalone
            hasMore
            loadMoreButtonProps={{
              loading: readingGroup === group.id,
              disabled: locked && readingGroup !== group.id,
            }}
            onLoadMore={() => void loadMore(group, !group.loaded || !!group.stale)}
            loadMoreLabel={
              group.error || group.stale
                ? t("Retry")
                : group.loaded
                  ? t("Load more issues")
                  : t("Load issues")
            }
          />
        ) : null}
      </div>
    );
  }

  function issueList(group: Group, issues: JiraBoardIssue[], column?: JiraColumn) {
    const filtered = visible(issues);
    if (!filtered.length) return null;
    const positions = new Map(issues.map((issue, index) => [issue.identifier, index]));
    return (
      <ContinuousList
        fill={mode === "kanban"}
        className="px-1 overscroll-none"
        items={filtered}
        stateKey={`jira-board:${boardId}:${scope}:${group.id}:${column?.name ?? "all"}`}
        itemKey={(issue) => issue.id}
        requiredKey={selectedIssueId}
        estimateSize={150}
        // Choose from the loaded column size so filtering cannot mount the whole column.
        windowThreshold={column && issues.length > 24 ? 0 : undefined}
        renderItem={(issue) => card(issue, group, issues, positions.get(issue.identifier)!, column)}
      />
    );
  }

  const noBoards = !loading && !boards.length && !error;
  const view = (
    <Text
      as="section"
      tone="neutral"
      className="jira-board-view flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={t("Jira board")}
      aria-busy={loading || busy || readingGroup !== null}
    >
      <JiraBoardToolbar
        boards={boards}
        boardId={boardId}
        sprints={configuration?.sprints ?? []}
        mode={mode}
        scope={scope}
        search={search}
        filterTrigger={filterTrigger}
        locked={locked}
        loading={loading}
        refreshDisabled={busy || readingGroup !== null || pick !== null}
        onBoardChange={(id) => {
          setBoardId(id);
          setScope("board");
          setBacklogUnavailableBoardId(null);
          setError(null);
          setNotice("");
        }}
        onModeChange={(value) => {
          setMode(value);
          setBacklogUnavailableBoardId(null);
          setError(null);
        }}
        onScopeChange={(value) => {
          setScope(value);
          setBacklogUnavailableBoardId(null);
          setError(null);
          setNotice("");
        }}
        onSearchChange={setSearch}
        onRefresh={() => {
          setError(null);
          setReload((value) => value + 1);
        }}
      />
      <LiveText
        className="sr-only"
        text={loading ? t("Loading Jira board…") : readingGroup ? t("Loading issues…") : ""}
      />
      {backlogUnavailableBoardId === boardId &&
      (mode === "planning" || scope === "board" || scope === "backlog") ? (
        <InlineMessage tone="info" className="jira-board-notice">
          {t(
            "Backlog is not enabled for this Jira board. Enable it in Jira board settings to use backlog planning. Available board issues remain visible.",
          )}
        </InlineMessage>
      ) : null}
      {pendingText ? (
        <Text as="div" size="caption" tone="secondary" className="jira-board-status">
          <LoadingText>{pendingText}</LoadingText>
        </Text>
      ) : activity ? (
        <Text as="div" size="caption" tone="secondary" className="jira-board-status">
          <LiveText text={activity} />
        </Text>
      ) : null}
      {error ? (
        <div className="jira-board-error">
          <ErrorNotice title={t("The Jira request failed.")} detail={error} />
        </div>
      ) : null}
      {pick ? (
        <Surface
          variant="card"
          padding="sm"
          className="jira-board-transition"
          role="group"
          aria-label={pick.issue.identifier}
        >
          <Text as="strong" size="inherit" tone="inherit" weight="medium">
            {pick.issue.identifier}, {t("Choose Jira transition")}
          </Text>
          {pick.choices.length ? (
            pick.choices.map((choice) => (
              <Button
                variant="ghost"
                key={choice.id}
                type="button"
                disabled={choice.requiresFields}
                disabledReason={t("This transition needs fields. Change it in Jira.")}
                onClick={() => void transition(pick.issue, choice.id, pick.anchor)}
              >
                {choice.name}
                {choice.requiresFields ? `, ${t("Requires fields in Jira")}` : ""}
              </Button>
            ))
          ) : (
            <EmptyState
              size="inline"
              kind="empty"
              description={t("No allowed transition to this column.")}
            />
          )}
          <Button
            variant="ghost"
            type="button"
            onClick={() =>
              openUrlSafely(pick.issue.url, (reason) => setError(jiraErrorMessage(reason)))
            }
          >
            {t("Open in Jira")}
          </Button>
          <Button variant="ghost" type="button" onClick={() => setPick(null)}>
            {t("Cancel")}
          </Button>
        </Surface>
      ) : null}
      {noBoards ? (
        <EmptyState
          kind="empty"
          context="panel"
          illustration="inbox-empty"
          title={t("No Jira boards found")}
          description={t("Create a board in Jira, or check that this account can see one.")}
          className="min-h-0 flex-1"
        />
      ) : null}
      {!loading && board?.kind === "scrum" && configuration?.sprints.length === 0 ? (
        <EmptyState
          size="inline"
          kind="empty"
          description={t("No active or future sprints on this board.")}
          inset="row"
        />
      ) : null}
      {noBoards ? null : mode === "kanban" ? (
        <ScrollArea
          {...pan}
          axis="both"
          scrollbar="always"
          onScrollCapture={continueNearEnd}
          onWheelCapture={continueOnWheel}
          className="jira-board-columns flex min-h-0 flex-1 items-stretch gap-3 px-3 pb-3 pt-2"
        >
          {loading && !configuration
            ? [0, 1, 2].map((column) => (
                <div
                  key={column}
                  className="jira-board-column flex min-h-0 flex-1 basis-60 flex-col"
                  aria-hidden="true"
                >
                  <SkeletonBar width="44%" className="m-2 mb-4" />
                  <BoardCardsLoading />
                </div>
              ))
            : null}
          {configuration?.columns.map((column, index) => {
            const group = groups[0];
            const issues = group?.issues.filter((i) => column.statusIds.includes(i.statusId)) ?? [];
            const id = `column:${index}`;
            return (
              <section
                key={index}
                className="jira-board-column flex min-h-0 flex-1 basis-60 flex-col overflow-hidden"
                aria-label={column.name}
                data-jira-drop={id}
                data-jira-group={group?.id}
                data-jira-column={index}
              >
                <header
                  {...surfaceAttributes(
                    { variant: "canvas" },
                    "sticky top-0 z-1 mb-2 flex min-w-0 items-center gap-2 px-1 py-2",
                  )}
                >
                  <Heading size="item" level={2} className="min-w-0 flex-1 break-words">
                    {column.name}
                  </Heading>
                  {group?.loaded ? (
                    <Text as="span" size="caption" tone="secondary" className="tabular-nums">
                      {visible(issues).length}
                      {group.token ? "+" : ""}
                    </Text>
                  ) : null}
                </header>
                {!column.statusIds.length ? (
                  <EmptyState
                    size="inline"
                    kind="empty"
                    description={t("No statuses mapped to this column.")}
                    inset="row"
                  />
                ) : null}
                {group ? issueList(group, issues, column) : null}
                {loading && !group?.loaded && !group?.error && column.statusIds.length > 0 ? (
                  <BoardCardsLoading />
                ) : null}
                {group?.loaded &&
                !group.stale &&
                !group.error &&
                !visible(issues).length &&
                !group.token &&
                column.statusIds.length ? (
                  <EmptyState
                    size="inline"
                    kind={narrowed ? "filtered" : "empty"}
                    description={narrowed ? t("No matches") : t("No issues")}
                    inset="row"
                  />
                ) : null}
              </section>
            );
          })}
          {groups[0] &&
          visible(groups[0].issues).some(
            (i) => !configuration?.columns.some((c) => c.statusIds.includes(i.statusId)),
          ) ? (
            <section
              className="jira-board-column flex min-h-0 flex-1 basis-60 flex-col overflow-hidden"
              aria-label={t("Unmapped statuses")}
            >
              <header
                {...surfaceAttributes({ variant: "canvas" }, "sticky top-0 z-1 mb-2 px-1 py-2")}
              >
                <Heading size="item" level={2}>
                  {t("Unmapped statuses")}
                </Heading>
              </header>
              {issueList(
                groups[0],
                groups[0].issues.filter(
                  (i) => !configuration?.columns.some((c) => c.statusIds.includes(i.statusId)),
                ),
              )}
            </section>
          ) : null}
        </ScrollArea>
      ) : (
        <div
          {...pan}
          onScrollCapture={continueNearEnd}
          onWheelCapture={continueOnWheel}
          className="jira-board-planning min-h-0 flex-1 overflow-auto px-3 pb-3 pt-2"
        >
          {loading && !groups.length ? <BoardCardsLoading /> : null}
          {groups.map((group, index) => {
            const open = expanded ? expanded.includes(group.id) : index === 0;
            const contentId = `jira-group-${boardId}-${group.id.replace(":", "-")}`;
            return (
              <Surface
                as="section"
                variant="page"
                frame="pane"
                edge="top"
                radius="none"
                padding="sm"
                key={group.id}
                className="jira-board-sprint mb-3"
                aria-label={group.name}
                data-jira-drop={group.id}
                data-jira-group={group.id}
                data-jira-expanded={open || undefined}
              >
                <Disclosure
                  variant="row"
                  open={open}
                  onOpenChange={(next) => {
                    const current = expanded ?? (groups[0] ? [groups[0].id] : []);
                    setExpanded(
                      next ? [...current, group.id] : current.filter((id) => id !== group.id),
                    );
                    if (next && (!group.loaded || group.stale)) void loadMore(group, true);
                  }}
                  summary={
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <Text
                        as="span"
                        size="secondary"
                        weight="medium"
                        tone="inherit"
                        className="min-w-0 flex-1 whitespace-normal break-words [overflow-wrap:anywhere]"
                      >
                        {group.name}
                      </Text>
                      {group.state ? (
                        <Text size="caption" tone="secondary">
                          {group.state === "active" ? t("Active sprint") : t("Future sprint")}
                        </Text>
                      ) : null}
                      {group.loaded ? (
                        <Text as="span" size="caption" tone="secondary" className="tabular-nums">
                          {visible(group.issues).length}
                          {group.token || group.stale ? "+" : ""}
                        </Text>
                      ) : null}
                    </span>
                  }
                >
                  {open ? (
                    <div id={contentId}>
                      {group.goal ? (
                        <Text
                          as="p"
                          size="caption"
                          tone="secondary"
                          className="px-1 pb-2 [overflow-wrap:anywhere]"
                        >
                          {group.goal}
                        </Text>
                      ) : null}
                      {issueList(group, group.issues)}
                      {!group.loaded && !group.error && (loading || readingGroup === group.id) ? (
                        <BoardCardsLoading />
                      ) : null}
                      {group.loaded &&
                      !group.stale &&
                      !group.error &&
                      !group.token &&
                      !visible(group.issues).length ? (
                        <EmptyState
                          size="inline"
                          kind={narrowed ? "filtered" : "empty"}
                          description={narrowed ? t("No matches") : t("Drop issues here")}
                          inset="row"
                        />
                      ) : null}
                    </div>
                  ) : null}
                </Disclosure>
                {open &&
                (group.error ||
                  group.stale ||
                  group.token ||
                  (!group.loaded && !loading && readingGroup !== group.id))
                  ? groupRecovery(group)
                  : null}
              </Surface>
            );
          })}
        </div>
      )}
      {mode === "kanban" && groups[0] ? (
        <div className="shrink-0 px-3">{groupRecovery(groups[0])}</div>
      ) : null}
    </Text>
  );
  if (!renderWorkspace) return view;
  const current =
    board && !loading && !error && !locked
      ? groups
          .filter((group) => group.loaded && !group.error && !group.stale)
          .map((group) =>
            canSummarize ? { ...group, issues: group.issues.filter(canSummarize) } : group,
          )
      : [];
  const issues = visible([
    ...new Map(current.flatMap((group) => group.issues).map((issue) => [issue.id, issue])).values(),
  ]);
  return renderWorkspace(
    view,
    issues,
    current.map((group) => ({
      id: group.id,
      label:
        group.name ||
        (group.id === "board"
          ? t("Board")
          : group.id === "backlog"
            ? t("Backlog")
            : configuration?.sprints.find((sprint) => "sprint:" + sprint.id === group.id)?.name ||
              t("Sprint")),
      open: () => {
        setScope(group.id);
        setMode("kanban");
        onScopeChanged?.();
      },
    })),
  );
}

function BoardCardsLoading() {
  return (
    <div aria-hidden="true" data-jira-cards-loading className="grid gap-1.5 px-1">
      {[0, 1].map((row) => (
        <Surface
          key={row}
          variant="card"
          frame="card"
          radius="row"
          padding="sm"
          className="grid gap-1"
        >
          <div className="grid gap-2 px-3 py-2">
            <SkeletonBar width="64%" height="0.875rem" />
            <SkeletonBar width="34%" />
          </div>
          <div className="flex min-h-7 items-center">
            <SkeletonBar width="28%" shape="pill" />
          </div>
        </Surface>
      ))}
    </div>
  );
}
