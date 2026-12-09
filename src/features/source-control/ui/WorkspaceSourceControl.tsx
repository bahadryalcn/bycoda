import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { Divider } from "../../../shared/ui/Divider";
import { InlineError } from "../../../shared/ui/InlineError";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useId, useRef, useState } from "react";
import {
  checkoutRowLabels,
  checkoutStateKey,
  checkoutRepositoryPaths,
  dropLegacyCheckoutSelections,
  sessionCheckout,
} from "../model/checkoutSelection";
import { hasUncommittedChanges, isAgentWorktree, worktreeRowTitle } from "../model/worktreeRows";
import { changeSectionRoots, overviewSectionRoots } from "../model/worktreeScope";
import { loadOnlyRepository, saveOnlyRepository } from "../model/onlyRepository";
import { t, useLocale } from "../../../shared/i18n/git";
import { basename, type GitFileDiffKind, type GitHistoryCommit } from "../../../platform/tauri/fs";
import { notifyGitChangedWith } from "../model/gitIndexStore";
import { RefreshCw } from "../../../shared/ui/icons";
import { GitChangesPanel } from "./GitChangesPanel";
import { GitPanelSections } from "./GitPanelSections";
import type { HarnessId } from "../../sessions";
import type { RepositoryReviewRequest } from "../model/workspaceRepositories";
import { loadTabGroupLabels, resolveTabGroupLabel } from "../../workspace/model/tabGroups";
import { isEqualOrInside, projectKey } from "../../../shared/lib/paths";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { loadRepositorySelection, saveRepositorySelection } from "../model/repositorySelection";
import { subscribeProjectPathsChanged } from "../../projects/public/recents";
import { worktreeDeletedExternally, type Worktree } from "../model/worktrees";
import { Button } from "../../../shared/ui/Button";
import { SearchableSelect, type SearchableSelectOption } from "../../../shared/ui/SearchableSelect";
import type { Segment } from "../../../shared/ui/SegmentedControl";
import { useGitSubmodules } from "../hooks/useGitSubmodules";
import { peekDiffIndex } from "../hooks/useDiffIndex";
import { useObservedDiffStats } from "../hooks/useProjectDiffStats";
import type { SubmodulePointers } from "../model/submodulePointers";
import { SubmodulePointer } from "./SubmodulePointer";
import {
  RepositoryStrip,
  type RepositoryFilter,
  type RepositoryStripItem,
} from "./RepositoryStrip";

const same = (a: string, b: string) => projectKey(a) === projectKey(b);

export function WorkspaceSourceControl({
  cwd,
  paths: listedPaths,
  enabled,
  textHarness,
  onOpen,
  worktrees = {},
  checkouts = false,
  focusPath,
  singleRepository = false,
  onRefresh,
  selectedCwd,
  selectedPath,
  selectedKind,
  selectedSha,
}: {
  cwd: string;
  paths: readonly string[];
  enabled: boolean;
  textHarness?: HarnessId;
  worktrees?: Readonly<Record<string, Worktree>>;
  /** Lists worktrees: the header focus shows one, otherwise the Master-Detail overview. */
  checkouts?: boolean;
  /** The worktree the sidebar header is focused on; none means the All-repositories overview. */
  focusPath?: string;
  /** Preserve the ordinary panel until this repository has initialized submodules. */
  singleRepository?: boolean;
  onRefresh?: () => void;
  /** Working copy of the open file the selection belongs to; defaults to the session's checkout. */
  selectedCwd?: string;
  selectedPath?: string;
  selectedKind?: GitFileDiffKind;
  selectedSha?: string;
  onOpen: (request: RepositoryReviewRequest) => void;
}) {
  useLocale();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- drops the retired review-target keys from localStorage once the overview mounts
  useEffect(() => {
    if (checkouts) dropLegacyCheckoutSelections();
  }, [checkouts]);
  // Worktrees deleted from another window, found before the worktree list catches up.
  const [gone, setGone] = useState<readonly string[]>([]);
  const paths = checkouts
    ? listedPaths.filter((path) => !gone.includes(projectKey(path)))
    : listedPaths;
  const scope = projectKey(cwd);
  const stateKey = checkouts
    ? checkoutStateKey(cwd, listedPaths)
    : `source-control:repositories:${scope}`;
  const repositoryListId = useId();
  const [listOpen, setListOpen] = useRetainedState(`${stateKey}:list-open`, true);
  // Repository choice of a multi-folder workspace; worktrees follow the header focus + Master-Detail strip.
  const [selected, setSelected] = useRetainedState<string | null>(`${stateKey}:selected`, () =>
    checkouts ? null : loadRepositorySelection(scope),
  );
  const choose = (value: string) => {
    setSelected(value);
    setListOpen(true);
    saveRepositorySelection(scope, value);
  };
  const [lastUsed, setLastUsed] = useRetainedState(`${stateKey}:last-used`, "");
  const [filterChoice, setFilterChoice] = useRetainedState<RepositoryFilter | "">(
    `${stateKey}:filter`,
    "",
  );
  // Single-repository mode: one section stays and the others are hidden until shown again.
  const projectRoot = Object.values(worktrees).find((tree) => tree.isMain)?.path ?? cwd;
  const [only, setOnly] = useRetainedState(`${stateKey}:only`, () =>
    checkouts ? loadOnlyRepository(projectKey(projectRoot)) : "",
  );
  const chooseOnly = (repository: string) => {
    setOnly(repository);
    saveOnlyRepository(projectKey(projectRoot), repository);
  };
  const [savedLabels, setSavedLabels] = useState(loadTabGroupLabels);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to saved workspace tab-group label updates
  useEffect(() => subscribeProjectPathsChanged(() => setSavedLabels(loadTabGroupLabels())), []);

  // A focus on a worktree that left the list (deleted elsewhere) quietly shows the overview.
  const focused = checkouts && focusPath ? paths.find((path) => same(path, focusPath)) : undefined;
  const listedTrees = paths.flatMap((path) => (worktrees[path] ? [worktrees[path]] : []));
  const sessionRoot = checkouts ? sessionCheckout(cwd, paths) : undefined;
  const changedRoots = checkouts && !focused ? changeSectionRoots(listedTrees, cwd) : [];
  const sectionRoots = !checkouts
    ? []
    : focused
      ? [focused]
      : (() => {
          const roots = overviewSectionRoots(listedTrees, cwd);
          return roots.length ? roots : [sessionRoot ?? paths[0] ?? cwd];
        })();

  const isWorktreeActive = (path: string) => {
    const tree = worktrees[path];
    return !!tree && (hasUncommittedChanges(tree) || (tree.unpushed ?? 0) > 0);
  };
  const activeWorktreeRoots = checkouts && !focused ? sectionRoots.filter(isWorktreeActive) : [];
  const cleanWorktreeRoots =
    checkouts && !focused ? sectionRoots.filter((p) => !isWorktreeActive(p)) : [];
  const agentWorktreeRoots =
    checkouts && !focused
      ? sectionRoots.filter((path) => worktrees[path] && isAgentWorktree(worktrees[path]))
      : [];
  const hasActiveFilter = activeWorktreeRoots.length > 0 && cleanWorktreeRoots.length > 0;
  const hasAgentsFilter = agentWorktreeRoots.length > 0;
  const filterOptions: Segment[] =
    checkouts && !focused && (hasActiveFilter || hasAgentsFilter)
      ? [
          ...(hasActiveFilter ? [{ value: "active", label: t("Active") }] : []),
          { value: "all", label: t("All") },
          ...(hasAgentsFilter ? [{ value: "agents", label: t("Agents") }] : []),
        ]
      : [];
  const effectiveFilter: RepositoryFilter =
    filterChoice && filterOptions.some((option) => option.value === filterChoice)
      ? filterChoice
      : hasActiveFilter
        ? "active"
        : "all";
  const visibleRoots = !checkouts
    ? paths
    : focused
      ? [focused]
      : effectiveFilter === "active" && activeWorktreeRoots.length > 0
        ? activeWorktreeRoots
        : effectiveFilter === "agents" && agentWorktreeRoots.length > 0
          ? agentWorktreeRoots
          : sectionRoots;

  // Choose the active worktree root before discovery so we only scan child repositories
  // of the selected checkout (1 scan instead of N scans across every worktree).
  const preferredRoot = checkouts
    ? (visibleRoots.find(
        (root) => lastUsed && (same(root, lastUsed) || isEqualOrInside(lastUsed, root)),
      ) ??
      visibleRoots[0] ??
      sectionRoots[0] ??
      cwd)
    : "";
  const discoveryRoots = checkouts
    ? preferredRoot
      ? [preferredRoot]
      : []
    : selected === cwd
      ? [...paths, cwd]
      : paths;
  const { modules, limits, error, refresh } = useGitSubmodules(discoveryRoots, enabled, true);
  const connectionShownCentrally = useConnectionErrorShownCentrally(error);
  // Another listed worktree is never a repository of this one, even when it sits inside its folder.
  const allSections = checkoutRepositoryPaths(checkouts ? sectionRoots : paths, modules).filter(
    (path) =>
      !checkouts ||
      sectionRoots.some((root) => same(root, path)) ||
      !paths.some((other) => same(other, path)),
  );
  const visibleSections = checkoutRepositoryPaths(checkouts ? visibleRoots : paths, modules).filter(
    (path) =>
      !checkouts ||
      visibleRoots.some((root) => same(root, path)) ||
      !paths.some((other) => same(other, path)),
  );
  const narrowed = checkouts && only ? allSections.find((path) => same(path, only)) : undefined;
  const repositories = narrowed ? [narrowed] : visibleSections;
  const childNames = new Map(
    Object.entries(modules).flatMap(([parent, children]) =>
      children.map(
        (path) => [projectKey(path), path.slice(parent.replace(/[\\/]+$/, "").length + 1)] as const,
      ),
    ),
  );
  // A saved submodule may precede discovery. Keep its target while its parent
  // is loading instead of briefly rendering every repository.
  const pendingSelection =
    !checkouts &&
    selected &&
    paths.some((path) => isEqualOrInside(selected, path) && modules[path] === undefined)
      ? selected
      : "";
  const activeWorkspaceTarget = checkouts
    ? ""
    : selected && projectKey(selected) === projectKey(cwd)
      ? cwd
      : (allSections.find((path) => projectKey(path) === projectKey(selected ?? "")) ??
        pendingSelection);
  // The shown worktree's folder can vanish before the worktree list reports it. True when the
  // folder is confirmed deleted (it then leaves the list and the overview shows).
  const confirmGone = async (path: string) => {
    try {
      const deleted = await worktreeDeletedExternally(path);
      if (deleted && paths.length > 1) setGone((current) => [...current, projectKey(path)]);
      if (deleted) onRefresh?.();
      return deleted;
    } catch {
      return false;
    }
  };
  const checkedWorktree = focused ?? "";
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- window focus and visibility listeners recheck that the shown worktree folder still exists
  useEffect(() => {
    if (!checkedWorktree) return;
    const check = () => {
      if (!document.hidden) void confirmGone(checkedWorktree);
    };
    check();
    const stopAppForeground = subscribeAppForeground(check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopAppForeground();
      document.removeEventListener("visibilitychange", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- confirmGone only closes over the latest list size and refresh callback.
  }, [checkedWorktree]);

  // One focused worktree without child repositories is the plain single-header panel; one
  // repository in a workspace needs no strip either.
  const target = checkouts
    ? focused && allSections.length === 1 && !narrowed
      ? focused
      : ""
    : activeWorkspaceTarget ||
      (allSections.length === 1 && !pendingSelection ? allSections[0] : "");

  // Each parent's gitlink rows, shown on the submodule rows listed below it.
  const [pointers, setPointers] = useState<Record<string, SubmodulePointers>>({});
  const submodulesOf = (parent: string) => {
    const children = allSections.filter((path) => path !== parent && isEqualOrInside(path, parent));
    if (children.length === 0) return undefined;
    return {
      paths: children.map((path) => path.slice(parent.replace(/[\\/]+$/, "").length + 1)),
      onPointers: (value: SubmodulePointers) =>
        setPointers((current) =>
          current[parent]?.files === value.files ||
          (!current[parent]?.files.length && !value.files.length)
            ? current
            : { ...current, [parent]: value },
        ),
    };
  };
  const pointerOf = (path: string) => {
    for (const [parent, entry] of Object.entries(pointers)) {
      const file = entry.files.find((item) => projectKey(item.path) === projectKey(path));
      if (file)
        return (
          <SubmodulePointer
            parent={name(parent)}
            file={file}
            onOpen={() =>
              onOpen({
                type: "diff",
                cwd: parent,
                path: file.relative,
                kind: file.unstaged ? "unstaged" : "staged",
              })
            }
            onAct={(action) => entry.act(file, action)}
          />
        );
    }
    return undefined;
  };
  const own = (path: string) => {
    const session = checkouts ? sessionCheckout(cwd, paths) : undefined;
    return session
      ? projectKey(path) === projectKey(session)
      : projectKey(path) === projectKey(cwd);
  };
  // The open file's checkout carries the selection; it may be another worktree than the session's.
  const selects = (path: string) => {
    if (!selectedCwd) return own(path);
    const selection = checkouts ? sessionCheckout(selectedCwd, paths) : selectedCwd;
    return !!selection && projectKey(path) === projectKey(selection);
  };
  const projectLabel = resolveTabGroupLabel(
    projectKey(projectRoot),
    savedLabels,
    basename(projectRoot),
  );
  // The project folder reads as the project; any other worktree as its branch.
  const name = (path: string) =>
    (worktrees[path] && !worktrees[path].isMain ? worktreeRowTitle(worktrees[path]) : undefined) ||
    childNames.get(projectKey(path)) ||
    resolveTabGroupLabel(projectKey(path), savedLabels, basename(path));
  const callbacks = (path: string) => ({
    onOpenFile: (file: string, kind: GitFileDiffKind, pin?: boolean) =>
      onOpen({ type: "diff", cwd: path, path: file, kind, pin }),
    onOpenInEditor: (file: string, pin?: boolean) =>
      onOpen({ type: "file", cwd: path, path: file, pin }),
    onOpenAllChanges: (kind: GitFileDiffKind) => onOpen({ type: "diff", cwd: path, kind }),
    onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) =>
      onOpen({ type: "commit", cwd: path, commit, pin }),
  });

  // The single focused repository in Master-Detail mode: user choice -> active worktree -> session -> first.
  const listed = (path: string) =>
    path ? repositories.find((item) => same(item, path)) : undefined;
  const activeRepo =
    listed(lastUsed) ??
    (changedRoots.length
      ? repositories.find((path) => changedRoots.some((r) => same(r, path)))
      : undefined) ??
    repositories.find(own) ??
    repositories[0] ??
    cwd;

  // Targeted refresh: refreshes the focused repository and worktree list without scanning every checkout.
  const refreshFocused = () => {
    onRefresh?.();
    const focusedPath = target || activeRepo;
    notifyGitChangedWith(focusedPath, "checkout", { refresh: true });
  };
  // Explicit strip/header refresh: also re-runs submodule/nested-repo discovery for the active scope.
  const refreshAll = () => {
    onRefresh?.();
    refresh();
    const focusedPath = target || activeRepo;
    notifyGitChangedWith(focusedPath, "checkout", { refresh: true });
  };

  const plain = singleRepository && allSections.length === 1 && !pendingSelection && !narrowed;
  // Worktrees have no extra dropdown header: the sidebar header chooses the worktree and
  // the Master-Detail strip switches repositories. Multi-folder workspaces keep their selector.
  const showHeader = !checkouts && (!plain || !!error);
  const targetTitle = target
    ? [name(target), target].join(" · ")
    : `${t("Repository")} · ${t("All repositories")}`;
  const targetOptions: SearchableSelectOption[] = [
    { value: "", label: t("All repositories") },
    ...allSections.map((path) => ({
      value: path,
      label: name(path),
      keywords: path,
      description: path,
    })),
    ...(pendingSelection &&
    !allSections.some((path) => projectKey(path) === projectKey(pendingSelection))
      ? [{ value: pendingSelection, label: name(pendingSelection), keywords: pendingSelection }]
      : []),
    ...(!allSections.includes(cwd)
      ? [{ value: cwd, label: `${name(cwd)} · ${t("Workspace")}` }]
      : []),
  ];

  const observedStats = useObservedDiffStats(repositories);
  const stripItems: RepositoryStripItem[] = repositories.map((path, index) => {
    const tree = worktrees[path];
    const nested = childNames.has(projectKey(path));
    const cachedIndex = peekDiffIndex(path);
    const stats = observedStats[index];
    const liveChanges = cachedIndex
      ? cachedIndex.files.length + (cachedIndex.conflicts?.length ?? 0)
      : stats
        ? stats.files
        : undefined;
    const liveAhead = cachedIndex?.upstream ? cachedIndex.ahead : (tree?.unpushed ?? 0);
    const liveBehind = cachedIndex?.upstream ? cachedIndex.behind : 0;

    if (nested) {
      return {
        path,
        title: childNames.get(projectKey(path)) ?? basename(path),
        detail: cachedIndex?.branch ?? undefined,
        tooltip: path,
        kind: "submodule",
        nested: true,
        changes: liveChanges,
        ahead: liveAhead,
        behind: liveBehind,
        pointer: pointerOf(path),
      };
    }
    if (tree) {
      if (tree.isMain) {
        return {
          path,
          title: projectLabel,
          detail: cachedIndex?.branch ?? tree.branch ?? undefined,
          tooltip: path,
          kind: "main",
          dirty: tree.dirty,
          changes: liveChanges,
          ahead: liveAhead,
          behind: liveBehind,
        };
      }
      if (isAgentWorktree(tree)) {
        return {
          path,
          title: cachedIndex?.branch ?? worktreeRowTitle(tree),
          tooltip: path,
          kind: "agent",
          dirty: tree.dirty,
          changes: liveChanges,
          ahead: liveAhead,
          behind: liveBehind,
        };
      }
      const labels = checkoutRowLabels({
        ...tree,
        branch: cachedIndex?.branch ?? tree.branch,
      });
      // Avoid repeating the project name as a muted detail on secondary worktrees.
      const detail =
        labels.detail && labels.detail.toLowerCase() !== projectLabel.toLowerCase()
          ? labels.detail
          : undefined;
      return {
        path,
        title: labels.title,
        detail,
        tooltip: path,
        kind: "worktree",
        dirty: tree.dirty,
        changes: liveChanges,
        ahead: liveAhead,
        behind: liveBehind,
      };
    }
    return {
      path,
      title: name(path),
      detail: cachedIndex?.branch ?? undefined,
      tooltip: path,
      kind: "repository",
      changes: liveChanges,
      ahead: liveAhead,
      behind: liveBehind,
      pointer: pointerOf(path),
    };
  });

  const showStrip = !target && !plain && (allSections.length > 1 || !!narrowed);
  // Stashes and Graph live once below the focused Master-Detail panel and follow the active
  // repository until the user explicitly pins another repository in the Graph header picker.
  const [sectionsChoice, setSectionsChoice] = useRetainedState(`${stateKey}:sections`, "");
  const sectionsChosen = sectionsChoice
    ? allSections.find((item) => same(item, sectionsChoice))
    : undefined;
  const sectionsCwd = sectionsChosen ?? activeRepo;
  const listRef = useRef<HTMLDivElement>(null);

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      data-workspace-source-control={cwd}
    >
      {showHeader ? (
        <div className="flex shrink-0 items-center gap-1 px-1.5 pt-1 pb-0.5">
          <Button
            variant="item"
            motion="none"
            className="w-auto shrink-0 gap-1"
            expanded={listOpen}
            chevron="start"
            aria-controls={repositoryListId}
            onClick={() => setListOpen((open) => !open)}
          >
            {t("Repository")}
          </Button>
          <Tooltip label={targetTitle} asChild>
            <div className="min-w-0 flex-1">
              <SearchableSelect
                hideLabel
                label={t("Repository")}
                value={target}
                onChange={choose}
                variant="row"
                options={targetOptions}
              />
            </div>
          </Tooltip>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Refresh source control")}
            disabled={!enabled}
            disabledReason={enabled ? undefined : t("Source control is not active for this view.")}
            onClick={refreshAll}
          >
            <RefreshCw className="icon-sm" />
          </Button>
        </div>
      ) : null}
      {error && !connectionShownCentrally ? (
        <InlineError
          inset="row"
          className="shrink-0"
          details={error}
          retry={{ onRetry: refreshAll, disabled: !enabled, label: t("Retry") }}
        >
          {t("Could not refresh repositories.")}
        </InlineError>
      ) : null}
      {Object.keys(limits).length > 0 ? (
        <Text as="div" size="caption" tone="secondary" className="shrink-0 px-2">
          <Tooltip
            label={t("The scan reached a size limit, so repositories beyond it are not listed.")}
            asChild
          >
            <span>{t("Repositories found: {p0} (scan limited)", { p0: repositories.length })}</span>
          </Tooltip>
        </Text>
      ) : null}
      <div
        id={repositoryListId}
        ref={listRef}
        className={!plain && !checkouts && !listOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"}
        data-checkout-overview={checkouts && !target ? "true" : undefined}
      >
        {showStrip ? (
          <>
            <RepositoryStrip
              items={stripItems}
              selectedPath={activeRepo}
              onSelect={(path) => setLastUsed(path)}
              filter={filterOptions.length > 1 ? effectiveFilter : undefined}
              onFilterChange={filterOptions.length > 1 ? setFilterChoice : undefined}
              filterOptions={filterOptions.length > 1 ? filterOptions : undefined}
              onRefresh={!showHeader ? refreshAll : undefined}
              enabled={enabled}
            />
            {narrowed ? (
              <div className="flex shrink-0 items-center px-2 pb-1">
                <Button size="xs" variant="ghost" motion="none" onClick={() => chooseOnly("")}>
                  {t("Show all repositories")}
                </Button>
              </div>
            ) : null}
            <Divider />
          </>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <GitChangesPanel
            key={target || activeRepo}
            cwd={target || activeRepo}
            submodules={submodulesOf(target || activeRepo)}
            pointer={pointerOf(target || activeRepo)}
            hideSections={showStrip}
            enabled={enabled}
            textHarness={textHarness}
            selectedPath={selects(target || activeRepo) ? selectedPath : undefined}
            selectedKind={selects(target || activeRepo) ? selectedKind : undefined}
            selectedSha={selects(target || activeRepo) ? selectedSha : undefined}
            refreshInTarget={showHeader}
            checkout={
              checkouts
                ? {
                    onRefresh: refreshFocused,
                    onMissing: () => confirmGone(target || activeRepo),
                  }
                : undefined
            }
            {...callbacks(target || activeRepo)}
          />
        </div>
        {showStrip && sectionsCwd ? (
          <GitPanelSections
            key={sectionsCwd}
            cwd={sectionsCwd}
            enabled={enabled}
            selectedSha={selects(sectionsCwd) ? selectedSha : undefined}
            onOpenCommit={callbacks(sectionsCwd).onOpenCommit}
            paneRef={listRef}
            repositories={{
              value: sectionsChosen ?? "",
              onChange: setSectionsChoice,
              options: [
                { value: "", label: `${t("Auto")} · ${name(activeRepo)}` },
                ...allSections.map((path) => ({
                  value: path,
                  label: name(path),
                  description: path,
                })),
              ],
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
