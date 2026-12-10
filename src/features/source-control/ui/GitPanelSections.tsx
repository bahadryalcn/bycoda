import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import { observeResize } from "../../../shared/lib/observeResize";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale, useT } from "../../../shared/i18n/git";
import { useFormat } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { ContextMenu } from "../../../shared/ui/ContextMenu";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Popover } from "../../../shared/ui/Popover";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Text } from "../../../shared/ui/Text";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { Plus } from "../../../shared/ui/icons";
import { gitStashList, type GitHistoryCommit } from "../../../platform/tauri/fs";
import { GIT_ACTIONS, useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { useDiffIndex } from "../hooks/useDiffIndex";
import { useGitResource } from "../hooks/useGitResource";
import { usePrStatus } from "../hooks/usePrStatus";
import {
  saveGitPanelSection,
  useGitPanelSections,
  type GitPanelSection,
  type SectionRepositoryChoice,
} from "../model/panelSections";
import { GitFeedback } from "./GitFeedback";
import { GitHistoryGraph } from "./GitHistoryGraph";
import { GitPullRequestSection } from "./GitPullRequestSection";
import { GitStashSection } from "./GitStashSection";
import { PullRequestOpenContext } from "./PullRequestOpenContext";

type DockKey = GitPanelSection | null;

/**
 * Compact 1-row bottom utility dock for Stashes, Pull request and Graph.
 * Clicking any control opens an upward Popover above the dock so the changed-files list
 * keeps 100% of the sidebar height without vertical jumping.
 */
export function GitPanelSections({
  cwd,
  enabled,
  hasChanges,
  selectedSha,
  onOpenCommit,
  paneRef,
  repositories,
  pullRequestBranch,
  hasRemote,
  canCreatePr = false,
  onCreatePr,
}: {
  cwd: string;
  enabled: boolean;
  hasChanges?: boolean;
  selectedSha?: string;
  onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) => void;
  paneRef: RefObject<HTMLDivElement | null>;
  /** Legacy overview repository choice, retained for backwards compatibility. */
  repositories?: SectionRepositoryChoice;
  /** The checked-out branch; its open pull request (or empty PR state) shows in the dock. */
  pullRequestBranch?: string;
  /** Whether the repository has a remote configured for pull request lookups. */
  hasRemote?: boolean;
  /** Whether Create PR is currently eligible on this branch. */
  canCreatePr?: boolean;
  /** Opens/runs the Create PR action for the focused branch. */
  onCreatePr?: () => void;
}) {
  useLocale();
  const translate = useT();
  const format = useFormat();
  const shown = useGitPanelSections();
  const { index } = useDiffIndex(cwd, enabled && !!repositories, true, paneRef);
  const [openDock, setOpenDock] = useState<DockKey>(null);
  const [fullGraphOpen, setFullGraphOpen] = useState(false);
  const [dockWidth, setDockWidth] = useState(0);

  const dockRef = useRef<HTMLDivElement>(null);

  const stashSupported = useRemoteSupports(cwd, GIT_ACTIONS) === true;
  const stashActive = shown.stashes && enabled && !!cwd && cwd !== "~" && stashSupported;
  const readStashes = useCallback(() => gitStashList(cwd), [cwd]);
  const { data: stashes } = useGitResource(cwd, `stashes:${cwd}`, stashActive, readStashes);
  const stashCount = stashes?.length ?? 0;

  const prBranch = pullRequestBranch ?? (repositories ? (index?.branch ?? undefined) : undefined);
  const prHasRemote =
    hasRemote ?? (repositories ? Boolean(index?.remote) : Boolean(pullRequestBranch));
  const {
    pr,
    loading: prLoading,
    unsupported: prUnsupported,
    error: prError,
    reload: reloadPr,
  } = usePrStatus(
    cwd,
    shown.pullRequest && prHasRemote ? prBranch : undefined,
    shown.pullRequest && enabled && prHasRemote,
  );
  const openPullRequest = useContext(PullRequestOpenContext);

  const hasOpenPr = pr?.state === "open" && Boolean(pr.url);
  const showStashes = shown.stashes && stashSupported;
  const showPr = shown.pullRequest;
  const showGraph = shown.graph;
  const showDock =
    !(repositories && (!index || index.repository === false)) &&
    (showStashes || showPr || showGraph);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to ResizeObserver on the dock container so upward popovers match the Changes panel width
  useEffect(() => {
    if (!showDock) return;
    const element = dockRef.current;
    if (!element) return;
    const measure = (width: number) => {
      const next = Math.round(width);
      if (next > 0) setDockWidth((current) => (current === next ? current : next));
    };
    measure(element.offsetWidth || element.getBoundingClientRect().width);
    return observeResize(element, (entry) =>
      measure(entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width),
    );
  }, [showDock]);

  if (!showDock) return null;

  const panelWidth = dockWidth > 12 ? dockWidth - 12 : dockWidth > 0 ? dockWidth : undefined;

  const toggleDock = (key: GitPanelSection) => {
    setOpenDock((current) => (current === key ? null : key));
  };

  return (
    <>
      {showPr && prUnsupported ? (
        <div
          {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0")}
          data-git-pr-unsupported=""
        >
          <InlineMessage tone="neutral" inset="row" live="off">
            {translate("Update bycoda Host to see pull requests.")}
          </InlineMessage>
        </div>
      ) : null}
      <div
        ref={dockRef}
        {...surfaceAttributes(
          { frame: "pane", edge: "top" },
          "flex shrink-0 items-center gap-1 px-1.5 py-1",
        )}
        data-git-panel-dock=""
      >
        {showStashes ? (
          <Button
            variant="item"
            size="sm"
            motion="none"
            type="button"
            selected={openDock === "stashes"}
            expanded={openDock === "stashes"}
            aria-haspopup="dialog"
            data-section="stashes"
            className="min-w-0 flex-1 justify-center gap-1"
            onClick={() => toggleDock("stashes")}
          >
            <Text size="caption" truncate>
              {t("Stashes")}
            </Text>
            {stashCount > 0 ? (
              <Badge size="xs" tone="neutral" appearance="subtle">
                {format.formatNumber(stashCount)}
              </Badge>
            ) : null}
          </Button>
        ) : null}

        {showPr ? (
          <Button
            variant="item"
            size="sm"
            motion="none"
            type="button"
            selected={openDock === "pullRequest"}
            expanded={openDock === "pullRequest"}
            aria-haspopup="dialog"
            data-section="pullRequest"
            data-git-pull-request=""
            className="min-w-0 flex-1 justify-center gap-1"
            onClick={() => toggleDock("pullRequest")}
          >
            <Text size="caption" truncate>
              {hasOpenPr && pr ? `${t("PR")} #${pr.number}` : t("Pull request")}
            </Text>
            {prLoading ? (
              <WorkingIndicator size="xs" label={t("Checking pull request…")} />
            ) : !hasOpenPr && canCreatePr && onCreatePr && !prUnsupported ? (
              <Plus aria-hidden className="icon-xs shrink-0" tone="secondary" />
            ) : null}
          </Button>
        ) : null}

        {showGraph ? (
          <Button
            variant="item"
            size="sm"
            motion="none"
            type="button"
            selected={openDock === "graph"}
            expanded={openDock === "graph"}
            aria-haspopup="dialog"
            data-section="graph"
            className="min-w-0 flex-1 justify-center gap-1"
            onClick={() => toggleDock("graph")}
          >
            <Text size="caption" truncate>
              {t("Graph")}
            </Text>
          </Button>
        ) : null}
      </div>

      {openDock === "stashes" && showStashes ? (
        <Popover
          anchor={dockRef}
          side="top"
          align="center"
          width={panelWidth}
          minWidth={panelWidth == null ? 280 : undefined}
          maxHeight={460}
          kind="dialog"
          aria-label={t("Stashes")}
          onDismiss={() => setOpenDock(null)}
          className="flex flex-col overflow-hidden"
        >
          <GitStashSection
            key={cwd}
            cwd={cwd}
            enabled={enabled}
            hasChanges={
              hasChanges ?? (!!index && (index.files.length > 0 || !!index.conflicts?.length))
            }
            onOpenCommit={(commit, pin) => {
              setOpenDock(null);
              onOpenCommit(commit, pin);
            }}
            popover
          />
        </Popover>
      ) : null}

      {openDock === "pullRequest" && showPr ? (
        <Popover
          anchor={dockRef}
          side="top"
          align="center"
          width={panelWidth}
          minWidth={panelWidth == null ? 280 : undefined}
          maxHeight={480}
          kind="dialog"
          aria-label={t("Pull request")}
          onDismiss={() => setOpenDock(null)}
          className="flex flex-col overflow-hidden"
        >
          {hasOpenPr && pr ? (
            <GitPullRequestSection
              cwd={cwd}
              pr={pr}
              popover
              onFocus={
                openPullRequest
                  ? () => {
                      setOpenDock(null);
                      openPullRequest(pr.url);
                    }
                  : undefined
              }
            />
          ) : (
            <div className="flex min-h-0 flex-col pb-1" data-git-pull-request-empty="">
              <SectionLabel
                className="px-1.5"
                actions={
                  prLoading ? (
                    <WorkingIndicator size="xs" label={t("Checking pull request…")} />
                  ) : canCreatePr && onCreatePr && !prUnsupported ? (
                    <Button
                      iconOnly
                      size="sm"
                      label={t("Create PR")}
                      tooltip={t("Create PR")}
                      variant="ghost"
                      motion="none"
                      type="button"
                      onClick={() => {
                        setOpenDock(null);
                        onCreatePr();
                      }}
                    >
                      <Plus className="icon-sm" strokeWidth={1.75} />
                    </Button>
                  ) : undefined
                }
              >
                {t("Pull request")}
              </SectionLabel>
              {prUnsupported ? (
                <InlineMessage tone="neutral" inset="row" live="off">
                  {translate("Update bycoda Host to see pull requests.")}
                </InlineMessage>
              ) : prError ? (
                <GitFeedback
                  title={t("Couldn’t check pull request")}
                  detail={prError}
                  onRetry={reloadPr}
                />
              ) : prLoading ? (
                <LoadingText size="caption" tone="secondary" inset="row">
                  {t("Checking pull request…")}
                </LoadingText>
              ) : !prBranch ? (
                <EmptyState
                  size="inline"
                  kind="empty"
                  inset="row"
                  description={t("Detached HEAD")}
                />
              ) : !prHasRemote ? (
                <EmptyState size="inline" kind="empty" inset="row" description={t("No remote")} />
              ) : (
                <EmptyState
                  size="inline"
                  kind="empty"
                  inset="row"
                  description={t("No open pull request")}
                  action={
                    canCreatePr && onCreatePr
                      ? {
                          label: t("Create PR"),
                          onClick: () => {
                            setOpenDock(null);
                            onCreatePr();
                          },
                        }
                      : undefined
                  }
                />
              )}
            </div>
          )}
        </Popover>
      ) : null}

      {(openDock === "graph" || fullGraphOpen) && showGraph ? (
        <Popover
          anchor={dockRef}
          side="top"
          align="center"
          width={panelWidth}
          minWidth={panelWidth == null ? 280 : undefined}
          maxHeight={520}
          kind="dialog"
          aria-label={t("Graph")}
          onDismiss={() => {
            if (!fullGraphOpen) setOpenDock(null);
          }}
          className="flex h-112 flex-col overflow-hidden"
        >
          <GitHistoryGraph
            cwd={cwd}
            enabled={enabled}
            expanded
            popover
            selectedSha={selectedSha}
            repositories={repositories}
            onToggleExpanded={() => setOpenDock(null)}
            onFullOpenChange={(open) => {
              setFullGraphOpen(open);
              if (!open) setOpenDock(null);
            }}
            onOpenCommit={(commit, pin) => {
              setOpenDock(null);
              onOpenCommit(commit, pin);
            }}
          />
        </Popover>
      ) : null}
    </>
  );
}

const SECTIONS: GitPanelSection[] = ["stashes", "pullRequest", "graph"];
const SECTION_LABELS: Record<GitPanelSection, () => string> = {
  stashes: () => t("Stashes"),
  pullRequest: () => t("Pull request"),
  graph: () => t("Graph"),
};

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")
  );
}

/**
 * Right-click on the panel's own surface (not a file, stash or commit row, which
 * keep their menus) chooses the visible sections and panel preferences.
 */
export function usePanelPreferencesMenu({
  autoFetch,
  canFetch,
  onToggleAutoFetch,
}: {
  autoFetch: boolean;
  canFetch: boolean;
  onToggleAutoFetch: () => void;
}) {
  useLocale();
  const shown = useGitPanelSections();
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || isEditable(event.target)) return;
    event.preventDefault();
    setPoint({ x: event.clientX, y: event.clientY });
  };
  const menu = point ? (
    <ContextMenu
      x={point.x}
      y={point.y}
      ariaLabel={t("Source Control")}
      items={[
        ...SECTIONS.map((section) => ({
          kind: "item" as const,
          id: section,
          label: SECTION_LABELS[section](),
          checked: shown[section],
        })),
        { kind: "sep" as const },
        {
          kind: "item" as const,
          id: "auto-fetch",
          label: t("Auto Fetch"),
          checked: autoFetch,
          disabled: !canFetch,
        },
      ]}
      onPick={(id) => {
        setPoint(null);
        if (id === "auto-fetch") onToggleAutoFetch();
        else if (SECTIONS.includes(id as GitPanelSection))
          saveGitPanelSection(id as GitPanelSection, !shown[id as GitPanelSection]);
      }}
      onClose={() => setPoint(null)}
    />
  ) : null;
  return { onContextMenu, menu };
}
