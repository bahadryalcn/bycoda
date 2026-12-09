import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale, useT } from "../../../shared/i18n/git";
import { ContextMenu } from "../../../shared/ui/ContextMenu";
import { Divider } from "../../../shared/ui/Divider";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import type { GitHistoryCommit } from "../../../platform/tauri/fs";
import { useDiffIndex } from "../hooks/useDiffIndex";
import {
  saveGitPanelSection,
  useGitPanelSections,
  type GitPanelSection,
  type SectionRepositoryChoice,
} from "../model/panelSections";
import {
  GitHistoryGraph,
  GraphResizeSash,
  GRAPH_PANEL_DEFAULT,
  GRAPH_PANEL_MIN,
  loadGraphPanelHeight,
  saveGraphPanelHeight,
} from "./GitHistoryGraph";
import { GitStashSection } from "./GitStashSection";
import { GitPullRequestSection } from "./GitPullRequestSection";
import { PullRequestOpenContext } from "./PullRequestOpenContext";
import { usePrStatus } from "../hooks/usePrStatus";

// Session-wide disclosure memory.
let graphOpen = true;

/**
 * Stashes and the commit graph below a repository's changes, each hideable from the panel
 * menu. A multi-repository overview renders them once, for the repository `repositories` names.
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
}: {
  cwd: string;
  enabled: boolean;
  hasChanges?: boolean;
  selectedSha?: string;
  onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) => void;
  paneRef: RefObject<HTMLDivElement | null>;
  /** Lets the user choose which repository of an overview these sections show. */
  repositories?: SectionRepositoryChoice;
  /**
   * The checked-out branch with a remote; its open pull request shows above the graph.
   * An overview leaves it out and reads the chosen repository's branch itself.
   */
  pullRequestBranch?: string;
}) {
  useLocale();
  const shown = useGitPanelSections();
  const { index } = useDiffIndex(cwd, enabled && !!repositories, true, paneRef);
  const [graphHeight, setGraphHeight] = useState(loadGraphPanelHeight);
  const [graphExpanded, setGraphExpanded] = useState(graphOpen);
  // A drag paints the graph box directly; re-rendering the whole panel every
  // frame made the sash lag behind the pointer. State updates once, on release.
  const graphBoxRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Measures the pane's DOM height before paint to keep the saved graph height inside it.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane || pane.clientHeight < GRAPH_PANEL_MIN + 160) return;
    const max = pane.clientHeight - 160;
    if (graphHeight > max) {
      setGraphHeight(max);
      saveGraphPanelHeight(max);
    }
  }, [graphHeight, paneRef]);

  // Overview rows can include folders that only contain child repositories.
  if (repositories && (!index || index.repository === false)) return null;
  // An overview names no branch; the chosen repository's own index does.
  const prBranch =
    pullRequestBranch ?? (repositories && index?.remote ? (index.branch ?? undefined) : undefined);

  return (
    <>
      {repositories && shown.stashes && !shown.graph ? (
        <div className="shrink-0 px-1">
          <Divider decorative />
          <SearchableSelect
            hideLabel
            label={t("Repository")}
            value={repositories.value}
            onChange={repositories.onChange}
            variant="row"
            side="top"
            options={repositories.options}
          />
        </div>
      ) : null}
      {shown.stashes ? (
        <GitStashSection
          // Its open row menu and confirmation belong to one repository.
          key={cwd}
          cwd={cwd}
          enabled={enabled}
          hasChanges={
            hasChanges ?? (!!index && (index.files.length > 0 || !!index.conflicts?.length))
          }
          onOpenCommit={onOpenCommit}
        />
      ) : null}
      {shown.pullRequest && prBranch ? (
        <BranchPullRequest cwd={cwd} branch={prBranch} enabled={enabled} />
      ) : null}
      {shown.graph && graphExpanded ? (
        <GraphResizeSash
          height={graphHeight}
          onHeightPaint={(next) => {
            if (graphBoxRef.current) graphBoxRef.current.style.height = `${next}px`;
          }}
          onHeightCommit={(next) => {
            setGraphHeight(next);
            saveGraphPanelHeight(next);
          }}
          maxHeight={() => {
            const pane = paneRef.current;
            if (!pane) return GRAPH_PANEL_DEFAULT * 3;
            return Math.max(GRAPH_PANEL_MIN, pane.clientHeight - 160);
          }}
        />
      ) : null}
      {shown.graph ? (
        <div
          ref={graphBoxRef}
          {...surfaceAttributes(
            { frame: "pane", edge: "top" },
            `shrink-0 overflow-hidden ${graphExpanded ? "min-h-0" : "h-7"}`,
          )}
          // Cap the shown height, not the saved one, so a shorter window keeps the
          // file list visible and the chosen height returns when it grows again.
          style={
            graphExpanded ? { height: graphHeight, maxHeight: "calc(100% - 160px)" } : undefined
          }
        >
          <GitHistoryGraph
            cwd={cwd}
            enabled={enabled}
            expanded={graphExpanded}
            selectedSha={selectedSha}
            repositories={repositories}
            onToggleExpanded={() => {
              graphOpen = !graphExpanded;
              setGraphExpanded(graphOpen);
            }}
            onOpenCommit={onOpenCommit}
          />
        </div>
      ) : null}
    </>
  );
}

/**
 * Shows the section only while the branch has an open pull request; its expand button and title
 * row open the app's pull request panel where the shell provides one.
 */
function BranchPullRequest({
  cwd,
  branch,
  enabled,
}: {
  cwd: string;
  branch: string;
  enabled: boolean;
}) {
  const translate = useT();
  const { pr, unsupported } = usePrStatus(cwd, branch, enabled);
  const openPullRequest = useContext(PullRequestOpenContext);
  if (unsupported)
    return (
      <div
        {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0")}
        data-git-pr-unsupported
      >
        <InlineMessage tone="neutral" inset="row" live="off">
          {translate("Update bycoda Host to see pull requests.")}
        </InlineMessage>
      </div>
    );
  if (pr?.state !== "open" || !pr.url) return null;
  const url = pr.url;
  return (
    <GitPullRequestSection
      cwd={cwd}
      pr={pr}
      onFocus={openPullRequest ? () => openPullRequest(url) : undefined}
    />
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
