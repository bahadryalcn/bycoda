import {
  useCallback,
  useContext,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale, useT } from "../../../shared/i18n/git";
import { ContextMenu } from "../../../shared/ui/ContextMenu";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Archive, Clock, GitGraph, GitPullRequest } from "../../../shared/ui/icons";
import { gitStashList, type GitDiffIndex, type GitHistoryCommit } from "../../../platform/tauri/fs";
import { GIT_ACTIONS, useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { useGitResource } from "../hooks/useGitResource";
import { usePrStatus } from "../hooks/usePrStatus";
import {
  saveGitPanelSection,
  saveGitPanelSectionOpen,
  useGitPanelSections,
  useGitPanelSectionsOpen,
  type GitPanelSection,
} from "../model/panelSections";
import {
  GitHistoryGraph,
  GraphResizeSash,
  loadGraphPanelHeight,
  saveGraphPanelHeight,
} from "./GitHistoryGraph";
import { GitPullRequestSection } from "./GitPullRequestSection";
import { GitStashSection } from "./GitStashSection";
import { openPullRequestLink, PullRequestOpenContext } from "./PullRequestOpenContext";

/**
 * Pull request, Graph and Stashes of the shown repository, open in place below the commit box.
 * Each collapses to its heading and gives its space back to the changed files; a section with
 * nothing to show (no open pull request, no stashes) is left out.
 */
export function GitPanelSections({
  cwd,
  index,
  enabled,
  hasChanges,
  selectedSha,
  onOpenCommit,
}: {
  cwd: string;
  index: Pick<GitDiffIndex, "branch" | "remote" | "upstream" | "ahead" | "aheadOfDefault">;
  enabled: boolean;
  hasChanges: boolean;
  selectedSha?: string;
  onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) => void;
}) {
  useLocale();
  const translate = useT();
  const shown = useGitPanelSections();
  const open = useGitPanelSectionsOpen();
  const [graphHeight, setGraphHeight] = useState(loadGraphPanelHeight);
  const sections = useRef<HTMLDivElement>(null);

  const stashSupported = useRemoteSupports(cwd, GIT_ACTIONS) === true;
  const stashActive = shown.stashes && enabled && !!cwd && cwd !== "~" && stashSupported;
  const readStashes = useCallback(() => gitStashList(cwd), [cwd]);
  const stashes = useGitResource(cwd, `stashes:${cwd}`, stashActive, readStashes);
  const showStashes = stashActive && (!!stashes.data?.length || !!stashes.error);

  const readsPr = shown.pullRequest && !!index.remote;
  const { pr, unsupported } = usePrStatus(
    cwd,
    readsPr ? (index.branch ?? undefined) : undefined,
    readsPr && enabled,
  );
  const openPullRequest = useContext(PullRequestOpenContext);
  const openPr = shown.pullRequest && pr?.state === "open" && pr.url ? pr : null;

  return (
    <div
      ref={sections}
      // The files keep the room they need first; what is left scrolls here.
      className={`flex min-h-0 flex-col overflow-y-auto overscroll-none ${hasChanges ? "shrink" : "flex-1"}`}
      data-git-panel-sections=""
    >
      {shown.pullRequest && unsupported ? (
        <div
          {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0")}
          data-git-pr-unsupported=""
        >
          <InlineMessage tone="neutral" inset="row" live="off">
            {translate("Update bycoda Host to see pull requests.")}
          </InlineMessage>
        </div>
      ) : null}
      {openPr ? (
        <GitPullRequestSection
          cwd={cwd}
          pr={openPr}
          onFocus={() => openPullRequestLink(cwd, openPr.url, openPullRequest)}
        />
      ) : null}
      {shown.graph ? (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "top" },
            open.graph
              ? `flex min-h-30 flex-col basis-(--git-graph-height) ${hasChanges ? "shrink" : "grow"}`
              : "shrink-0",
          )}
          style={{ "--git-graph-height": `${graphHeight}px` } as CSSProperties}
          data-section="graph"
        >
          {open.graph && hasChanges ? (
            <GraphResizeSash
              height={graphHeight}
              onHeightPaint={setGraphHeight}
              onHeightCommit={saveGraphPanelHeight}
              maxHeight={() => (sections.current?.parentElement?.clientHeight ?? 0) * 0.6}
            />
          ) : null}
          <GitHistoryGraph
            cwd={cwd}
            enabled={enabled}
            expanded={open.graph}
            upstream={index.upstream}
            ahead={index.upstream ? index.ahead : index.remote ? index.aheadOfDefault : 0}
            selectedSha={selectedSha}
            onToggleExpanded={() => saveGitPanelSectionOpen("graph", !open.graph)}
            onOpenCommit={onOpenCommit}
          />
        </div>
      ) : null}
      {showStashes ? (
        <GitStashSection
          key={cwd}
          cwd={cwd}
          enabled={enabled}
          hasChanges={hasChanges}
          onOpenCommit={onOpenCommit}
        />
      ) : null}
    </div>
  );
}

const SECTIONS: GitPanelSection[] = ["pullRequest", "graph", "stashes"];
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
          icon:
            section === "stashes" ? (
              <Archive className="icon-sm" strokeWidth={1.5} />
            ) : section === "pullRequest" ? (
              <GitPullRequest className="icon-sm" strokeWidth={1.5} />
            ) : (
              <GitGraph className="icon-sm" strokeWidth={1.5} />
            ),
          checked: shown[section],
        })),
        { kind: "sep" as const },
        {
          kind: "item" as const,
          id: "auto-fetch",
          label: t("Auto Fetch"),
          icon: <Clock className="icon-sm" strokeWidth={1.5} />,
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
