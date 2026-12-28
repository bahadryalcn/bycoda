import { useLayoutEffect, useRef, useState } from "react";
import { useFormat, useT } from "../../shared/i18n";
import { observeResize } from "../../shared/lib/observeResize";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import { Badge } from "../../shared/ui/Badge";
import { DiffStat } from "../../shared/ui/DiffStat";
import {
  ArrowLeft,
  ArrowRight,
  Chatting,
  FileScript,
  GitBranch,
  Inbox,
} from "../../shared/ui/icons";
import { LiveText } from "../../shared/ui/LiveText";
import { StatusDot } from "../../shared/ui/StatusDot";
import { Tab } from "../../shared/ui/Tabs";
import { Text } from "../../shared/ui/Text";
import { ExplorerMenu, type ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";
import {
  loadSidebarTabOrder,
  saveSidebarTabOrder,
  type SidebarTabId,
} from "../../features/settings/model/appearance";
import { changesTooltipDetails } from "./ChangesTabTooltip";
import type { useCheckoutChangeStats } from "./useCheckoutChangeStats";

const EMPTY_MENU_ITEMS: ExplorerMenuItem[] = [];

const COMPACT_TAB_ICONS: Record<SidebarTabId, typeof Chatting> = {
  sessions: Chatting,
  inbox: Inbox,
  files: FileScript,
  changes: GitBranch,
};

export type SidebarDiffStatFit = "full" | "compact" | "none";

/**
 * Picks full, compact or hidden diff counts so numbers are never clipped into a wrong value.
 * Compact is tried only when it differs from the full string; if neither fits, hide the churn.
 */
export function chooseSidebarDiffStatFit({
  availableWidth,
  fullWidth,
  compactWidth,
  hasCompact,
}: {
  availableWidth: number;
  fullWidth: number;
  compactWidth: number | null;
  hasCompact: boolean;
}): SidebarDiffStatFit {
  if (fullWidth <= availableWidth) return "full";
  if (hasCompact && (compactWidth === null || compactWidth <= availableWidth)) return "compact";
  return "none";
}

function outerWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  if (style.display === "none") return 0;
  if (style.display === "contents") {
    let total = 0;
    for (const child of element.children) {
      if (child instanceof HTMLElement) total += outerWidth(child);
    }
    return total;
  }
  const width = element.getBoundingClientRect().width;
  if (width <= 0) return 0;
  return width + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
}

function measureTabStatBudget(tab: HTMLElement, slot: HTMLElement): number | null {
  if (tab.clientWidth <= 0) return null;
  const tabStyle = getComputedStyle(tab);
  const inner =
    tab.clientWidth -
    (parseFloat(tabStyle.paddingLeft) || 0) -
    (parseFloat(tabStyle.paddingRight) || 0);
  if (inner <= 0) return null;
  const gap = parseFloat(tabStyle.columnGap || tabStyle.gap) || 0;
  let used = 0;
  let items = 0;
  for (const child of tab.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child === slot) {
      const slotStyle = getComputedStyle(slot);
      used += (parseFloat(slotStyle.marginLeft) || 0) + (parseFloat(slotStyle.marginRight) || 0);
      items += 1;
      continue;
    }
    const width = outerWidth(child);
    if (width <= 0) continue;
    used += width;
    items += 1;
  }
  return Math.max(0, Math.floor(inner - used - gap * Math.max(0, items - 1)));
}

type SidebarTabsOptions = Pick<
  ReturnType<typeof useCheckoutChangeStats>,
  "changeStats" | "changeScope" | "changeScopeLabel"
> & {
  workingSessionCount: number;
  changesPath?: string;
  /** Whether the total really adds up nested repositories. */
  includesNestedRepositories?: boolean;
  onTabChange: (tab: SidebarTabId) => void;
};

export function useSidebarTabs({
  workingSessionCount,
  changeStats,
  changeScope,
  changeScopeLabel,
  changesPath,
  includesNestedRepositories,
  onTabChange,
}: SidebarTabsOptions) {
  const t = useT();
  const format = useFormat();
  const tabLabels: Record<SidebarTabId, string> = {
    sessions: t("Sessions"),
    inbox: t("Inbox"),
    files: t("Explorer"),
    changes: t("Changes"),
  };
  const [tabOrder, setTabOrder] = useState<SidebarTabId[]>(loadSidebarTabOrder);
  const visibleTabs = tabOrder.filter((itemId) => itemId !== "inbox");
  const onTabsReorder = (ids: SidebarTabId[]) => {
    const next = [...ids];
    const inboxIndex = tabOrder.indexOf("inbox");
    if (inboxIndex >= 0) next.splice(inboxIndex, 0, "inbox");
    setTabOrder(next);
    saveSidebarTabOrder(next);
  };
  const sortable = useAnimatedReorder(visibleTabs, onTabsReorder, "x", undefined, {
    label: (itemId) => tabLabels[itemId],
  });
  const [viewTabMenu, setViewTabMenu] = useState<{
    x: number;
    y: number;
    tabId: Exclude<SidebarTabId, "inbox">;
  } | null>(null);
  const workingSessionsBadge =
    workingSessionCount > 0 ? (
      // Shell totals use the compact accent count; the shared live mark preserves
      // the distinction between working conversations and a plain total.
      <>
        <Badge
          variant="count"
          size="sm"
          tone="accent"
          appearance="subtle"
          icon={<TerminalSpinner />}
          aria-hidden="true"
          data-workspace-working-count
          className="ms-1 shrink-0"
        >
          {workingSessionCount}
        </Badge>
        {/* The count alone is not announced with its meaning; the live region carries the localized total. */}
        <LiveText
          className="sr-only"
          text={
            workingSessionCount === 1
              ? t("{p0} working session", {
                  p0: workingSessionCount,
                })
              : t("{p0} working sessions", {
                  p0: workingSessionCount,
                })
          }
        />
      </>
    ) : null;
  // The menu alternative to dragging a view tab, disabled at the ends of the row.
  const viewTabIndex = viewTabMenu ? visibleTabs.indexOf(viewTabMenu.tabId) : -1;
  const viewTabMenuItems: ExplorerMenuItem[] =
    viewTabIndex < 0
      ? EMPTY_MENU_ITEMS
      : [
          {
            kind: "item",
            id: "move-left",
            label: t("Move left"),
            icon: <ArrowLeft className="icon-sm" strokeWidth={1.5} />,
            disabled: viewTabIndex === 0,
          },
          {
            kind: "item",
            id: "move-right",
            label: t("Move right"),
            icon: <ArrowRight className="icon-sm" strokeWidth={1.5} />,
            disabled: viewTabIndex === visibleTabs.length - 1,
          },
        ];
  const onViewTabMenuPick = (id: string) => {
    const tabId = viewTabMenu?.tabId;
    setViewTabMenu(null);
    if (tabId && (id === "move-left" || id === "move-right")) {
      sortable.moveBy(tabId, id === "move-left" ? -1 : 1);
    }
  };

  const changeAdditions = changeStats?.additions ?? 0;
  const changeDeletions = changeStats?.deletions ?? 0;
  // Two different measures: how many files changed, and how many lines (churn).
  // Each is named wherever it is shown so the two are never read as one number.
  const changeFileCount = changeStats?.files ?? 0;
  const hasChangeStats = changeAdditions > 0 || changeDeletions > 0;
  const hasChanges = changeFileCount > 0 || hasChangeStats;
  const nestedRepositoriesText =
    hasChanges && includesNestedRepositories ? t("Includes nested repositories") : "";
  const changedFilesText =
    changeFileCount > 0
      ? changeFileCount === 1
        ? t("{p0} changed file", {
            p0: changeFileCount,
          })
        : t("{p0} changed files", {
            p0: changeFileCount,
          })
      : "";
  const changeChurnText = hasChangeStats
    ? [
        changeAdditions > 0 ? t("{p0} lines added", { p0: changeAdditions }) : "",
        changeDeletions > 0 ? t("{p0} lines removed", { p0: changeDeletions }) : "",
      ]
        .filter(Boolean)
        .join(", ")
    : "";
  const changesLabel = [
    tabLabels.changes,
    changeScopeLabel,
    changedFilesText,
    changeChurnText,
    nestedRepositoriesText,
  ]
    .filter(Boolean)
    .join(", ");
  // The Sessions badge counts working sessions, not all sessions.
  const sessionsLabel = workingSessionCount
    ? `${tabLabels.sessions}, ${
        workingSessionCount === 1
          ? t("{p0} working session", { p0: workingSessionCount })
          : t("{p0} working sessions", { p0: workingSessionCount })
      }`
    : tabLabels.sessions;

  const workspaceTabItems = visibleTabs.map((itemId) => {
    const isChangesTab = itemId === "changes";
    const Icon = COMPACT_TAB_ICONS[itemId];
    const label = isChangesTab
      ? changesLabel
      : itemId === "sessions"
        ? sessionsLabel
        : tabLabels[itemId];
    const tabDetails = isChangesTab
      ? [
          ...changesTooltipDetails({
            translate: t,
            format,
            scope: changeScope,
            path: changesPath,
            files: changeFileCount,
            additions: changeAdditions,
            deletions: changeDeletions,
          }),
          ...(nestedRepositoriesText ? [nestedRepositoriesText] : []),
        ]
      : itemId === "sessions" && workingSessionCount > 0
        ? [
            workingSessionCount === 1
              ? t("{p0} working session", {
                  p0: workingSessionCount,
                })
              : t("{p0} working sessions", {
                  p0: workingSessionCount,
                }),
          ]
        : [];
    return (
      <div
        key={itemId}
        ref={(el) => sortable.setItemRef(itemId, el)}
        className={`reorder-item workspace-tab relative flex min-w-0 touch-none items-stretch ${(itemId === "sessions" && workingSessionsBadge) || (isChangesTab && hasChangeStats) ? "flex-[1.4]" : "flex-1"}`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          sortable.onItemPointerDown(itemId, event);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setViewTabMenu({ x: event.clientX, y: event.clientY, tabId: itemId });
        }}
      >
        <Tab
          value={itemId}
          type="button"
          // Alt+Arrow moves the view tab without dragging; the menu offers the same move.
          onKeyDown={(event) => {
            sortable.onItemKeyDown(itemId, event);
          }}
          data-workspace-tab-counted={
            (itemId === "sessions" && workingSessionsBadge) ||
            (isChangesTab && (changeFileCount > 0 || hasChangeStats))
              ? ""
              : undefined
          }
          data-workspace-tab-churn={isChangesTab && hasChangeStats ? "" : undefined}
          aria-label={label}
          tooltip={tabLabels[itemId]}
          tooltipWhen="overflow"
          tooltipDetails={tabDetails}
          tooltipWide
          data-usage-guide={isChangesTab ? "changes" : itemId === "files" ? "files-tab" : undefined}
          data-tauri-drag-region="false"
          onClick={(event) => {
            event.preventDefault();
            if (sortable.consumeClick()) return;
            onTabChange(itemId);
          }}
          leading="none"
          className="flex min-w-0 flex-1 items-center justify-center gap-1 self-center overflow-hidden px-1"
        >
          <Icon className="workspace-tab-icon" aria-hidden="true" />
          <span className="workspace-tab-content flex min-w-0 items-center justify-center">
            {/* The label is never clipped: the container steps in bycoda.css drop it, then the
                churn compacts or hides, then the badge yields before anything would clip. */}
            <Text
              as="span"
              size="inherit"
              leading="snug"
              className="workspace-tab-label block whitespace-nowrap"
            >
              {tabLabels[itemId]}
            </Text>
          </span>
          {/* Outside the label so the churn outlives it: the icon already names the tab. */}
          {isChangesTab && hasChangeStats ? (
            <SidebarDiffStat
              additions={changeAdditions}
              deletions={changeDeletions}
              fileCount={changeFileCount}
            />
          ) : null}
          {/* Outside .workspace-tab-content so they survive the icon-only widths. Wide and medium
              tabs show the badge, narrow tabs a smaller one, the narrowest only a presence dot.
              The file count is its own measure, with or without line churn (binary, mode-only,
              conflict and count-only changes have no +/-). */}
          {isChangesTab && changeFileCount > 0 ? (
            <>
              <span className="workspace-tab-badge">
                <Badge
                  variant="count"
                  size="sm"
                  tone="neutral"
                  appearance="subtle"
                  max={999}
                  data-workspace-tab-file-count=""
                  role="img"
                  label={[changeScopeLabel, changedFilesText].filter(Boolean).join(", ")}
                  className="ms-1 shrink-0"
                >
                  {changeFileCount}
                </Badge>
              </span>
              <StatusDot label={changedFilesText} aria-hidden className="workspace-tab-dot" />
            </>
          ) : isChangesTab && hasChangeStats ? (
            <span
              className="workspace-tab-stats-compact"
              role="img"
              aria-label={[changeScopeLabel, changeChurnText].filter(Boolean).join(", ")}
            >
              <StatusDot
                label={changeChurnText}
                tone="neutral"
                aria-hidden
                className="self-center"
              />
            </span>
          ) : null}
          {itemId === "sessions" && workingSessionsBadge ? (
            <>
              <span className="workspace-tab-badge">{workingSessionsBadge}</span>
              <StatusDot label={t("Working")} aria-hidden className="workspace-tab-dot" />
            </>
          ) : null}
        </Tab>
      </div>
    );
  });

  const workspaceTabMenu =
    viewTabMenu && viewTabIndex >= 0 ? (
      <ExplorerMenu
        x={viewTabMenu.x}
        y={viewTabMenu.y}
        items={viewTabMenuItems}
        ariaLabel={`${tabLabels[viewTabMenu.tabId]} tab actions`}
        onPick={onViewTabMenuPick}
        onClose={() => setViewTabMenu(null)}
      />
    ) : null;

  return { workspaceTabItems, workspaceTabMenu };
}

function SidebarDiffStat({
  additions,
  deletions,
  fileCount,
}: {
  additions: number;
  deletions: number;
  fileCount: number;
}) {
  const format = useFormat();
  const slotRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<SidebarDiffStatFit>("full");
  const widthsRef = useRef<{
    key: string;
    full?: number;
    fullChars: number;
    compact?: number;
    compactChars: number;
    fullFailedAt?: number;
    compactFailedAt?: number;
  }>({ key: "", fullChars: 0, compactChars: 0 });

  const fullAdded =
    additions > 0 ? `+${format.formatNumber(additions, { maximumFractionDigits: 0 })}` : "";
  const fullRemoved =
    deletions > 0 ? `−${format.formatNumber(deletions, { maximumFractionDigits: 0 })}` : "";
  const compactAdded = additions > 0 ? `+${format.formatUnambiguousCompact(additions)}` : "";
  const compactRemoved = deletions > 0 ? `−${format.formatUnambiguousCompact(deletions)}` : "";
  const hasCompact = compactAdded !== fullAdded || compactRemoved !== fullRemoved;
  const fullChars = fullAdded.length + fullRemoved.length;
  const compactChars = compactAdded.length + compactRemoved.length;
  const measureKey = `${fullAdded}|${fullRemoved}|${compactAdded}|${compactRemoved}`;
  const effectiveFit: SidebarDiffStatFit = fit === "compact" && !hasCompact ? "full" : fit;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps tab diff numbers within the tab's available width before paint, starting from the current fit so clipped digits never flash
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const tab = slot?.closest<HTMLElement>('[role="tab"]');
    if (!slot || !tab) return;

    const measure = () => {
      if (widthsRef.current.key !== measureKey) {
        const prev = widthsRef.current;
        widthsRef.current = {
          key: measureKey,
          fullChars,
          compactChars,
          fullFailedAt:
            prev.fullFailedAt !== undefined && fullChars >= prev.fullChars
              ? prev.fullFailedAt
              : undefined,
          compactFailedAt:
            prev.compactFailedAt !== undefined && compactChars >= prev.compactChars
              ? prev.compactFailedAt
              : undefined,
        };
      }
      const widths = widthsRef.current;
      const content = contentRef.current;
      if (content && effectiveFit !== "none") {
        const measured = Math.ceil(
          Math.max(content.scrollWidth, content.getBoundingClientRect().width),
        );
        if (measured > 0) {
          if (effectiveFit === "full") {
            widths.full = measured;
            widths.fullFailedAt = undefined;
          } else {
            widths.compact = measured;
            widths.compactFailedAt = undefined;
          }
        }
      }
      const budget = measureTabStatBudget(tab, slot);
      if (budget === null) return;

      let next: SidebarDiffStatFit = effectiveFit;
      if (effectiveFit === "full") {
        if (widths.full === undefined) return;
        next = chooseSidebarDiffStatFit({
          availableWidth: budget,
          fullWidth: widths.full,
          compactWidth: widths.compact ?? null,
          hasCompact,
        });
        if (next !== "full") widths.fullFailedAt = budget;
      } else if (effectiveFit === "compact") {
        if (widths.full !== undefined && widths.full <= budget) {
          next = "full";
        } else if (
          widths.full === undefined &&
          (widths.fullFailedAt === undefined || budget > widths.fullFailedAt)
        ) {
          next = "full";
        } else if (widths.compact !== undefined && widths.compact > budget) {
          widths.compactFailedAt = budget;
          next = "none";
        }
      } else {
        if (widths.full !== undefined && widths.full <= budget) {
          next = "full";
        } else if (widths.compact !== undefined && widths.compact <= budget) {
          next = "compact";
        } else if (
          hasCompact &&
          widths.compact === undefined &&
          (widths.compactFailedAt === undefined || budget > widths.compactFailedAt)
        ) {
          next = "compact";
        } else if (
          !hasCompact &&
          widths.full === undefined &&
          (widths.fullFailedAt === undefined || budget > widths.fullFailedAt)
        ) {
          next = "full";
        }
      }

      if (next !== effectiveFit) setFit(next);
    };

    measure();
    return observeResize(tab, measure);
  }, [compactChars, effectiveFit, fileCount, fullChars, hasCompact, measureKey]);

  if (additions <= 0 && deletions <= 0) return null;

  return (
    <span ref={slotRef} data-fit={effectiveFit} className="workspace-tab-stats ms-1 shrink-0">
      {effectiveFit === "full" ? (
        <span key="full" ref={contentRef} className="inline-flex shrink-0 items-center">
          <DiffStat
            additions={additions}
            deletions={deletions}
            size="caption"
            weight="medium"
            className="font-sans"
          />
        </span>
      ) : effectiveFit === "compact" ? (
        <span
          key="compact"
          ref={contentRef}
          data-diff-stat-compact=""
          className="inline-flex shrink-0 items-baseline gap-1 font-sans tabular-nums whitespace-nowrap"
        >
          {compactAdded ? (
            <Text as="span" size="caption" weight="medium" tone="added" data-side="added">
              {compactAdded}
            </Text>
          ) : null}
          {compactRemoved ? (
            <Text as="span" size="caption" weight="medium" tone="removed" data-side="removed">
              {compactRemoved}
            </Text>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}
