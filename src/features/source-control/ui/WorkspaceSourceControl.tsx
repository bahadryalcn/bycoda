import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useState } from "react";
import {
  checkoutStateKey,
  checkoutRepositoryPaths,
  dropLegacyCheckoutSelections,
  sessionCheckout,
} from "../model/checkoutSelection";
import { worktreeRowTitle } from "../model/worktreeRows";
import { t, useLocale } from "../../../shared/i18n/git";
import {
  basename,
  gitStageFile,
  gitUnstageFile,
  type GitChangedFile,
  type GitFileDiffKind,
  type GitHistoryCommit,
} from "../../../platform/tauri/fs";
import { notifyGitChangedWith } from "../model/gitIndexStore";
import { GitChangesPanel } from "./GitChangesPanel";
import { CheckoutStatus } from "./CheckoutIdentity";
import {
  DirtyRepositoryRail,
  INLINE_REPOSITORY_LIMIT,
  RepositoryPickerTrigger,
  type RepositorySwitchItem,
} from "./RepositoryHeaderControl";
import type { HarnessId } from "../../sessions";
import type { RepositoryReviewRequest } from "../model/workspaceRepositories";
import { loadTabGroupLabels, resolveTabGroupLabel } from "../../workspace/model/tabGroups";
import { displayPath, isEqualOrInside, projectKey } from "../../../shared/lib/paths";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { loadRepositorySelection, saveRepositorySelection } from "../model/repositorySelection";
import { subscribeProjectPathsChanged } from "../../projects/public/recents";
import { worktreeDeletedExternally, type Worktree } from "../model/worktrees";
import { useGitSubmodules } from "../hooks/useGitSubmodules";
import { peekDiffIndex } from "../hooks/useDiffIndex";
import { useObservedDiffStats } from "../hooks/useProjectDiffStats";
import type { SubmodulePointers } from "../model/submodulePointers";
import { SubmodulePointer } from "./SubmodulePointer";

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
  /** Scopes Source Control to one active worktree; submodules sit inline in its header bar. */
  checkouts?: boolean;
  /** The active worktree selected in the sidebar header. */
  focusPath?: string;
  /** Keep the plain single-repository panel until submodules or child repositories are found. */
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
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- drops retired review-target keys from localStorage once mounted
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

  const [selected, setSelected] = useRetainedState<string | null>(`${stateKey}:selected`, () =>
    checkouts ? null : loadRepositorySelection(scope),
  );
  const [savedLabels, setSavedLabels] = useState(loadTabGroupLabels);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to saved workspace tab-group label updates
  useEffect(() => subscribeProjectPathsChanged(() => setSavedLabels(loadTabGroupLabels())), []);

  const projectRoot = Object.values(worktrees).find((tree) => tree.isMain)?.path ?? cwd;
  const sessionRoot = checkouts ? sessionCheckout(cwd, paths) : undefined;
  const activeCheckout = checkouts
    ? ((focusPath && paths.find((path) => same(path, focusPath))) ?? sessionRoot ?? paths[0] ?? cwd)
    : "";

  const discoveryRoots = checkouts ? [activeCheckout] : paths;
  const { modules, limits, error, refresh } = useGitSubmodules(discoveryRoots, enabled, true);
  const connectionShownCentrally = useConnectionErrorShownCentrally(error);

  // Another sibling worktree is never listed as a submodule of the active checkout, even if nested inside it.
  const allSections = checkoutRepositoryPaths(discoveryRoots, modules).filter(
    (path) =>
      !checkouts ||
      same(path, activeCheckout) ||
      !paths.some((other) => !same(other, activeCheckout) && same(other, path)),
  );

  const childNames = new Map(
    Object.entries(modules).flatMap(([parent, children]) =>
      children.map(
        (path) => [projectKey(path), path.slice(parent.replace(/[\\/]+$/, "").length + 1)] as const,
      ),
    ),
  );

  // Preserve a saved submodule selection while its parent is still loading discovery results.
  const pendingSelection =
    selected &&
    discoveryRoots.some((root) => isEqualOrInside(selected, root) && modules[root] === undefined)
      ? selected
      : "";

  const activeRepo =
    (selected ? allSections.find((path) => same(path, selected)) : undefined) ??
    (pendingSelection || undefined) ??
    allSections[0] ??
    activeCheckout ??
    cwd;

  const chooseRepo = (value: string) => {
    setSelected(value);
    if (!checkouts) saveRepositorySelection(scope, value);
  };

  // The shown worktree's folder can vanish before the worktree list reports it.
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

  const checkedWorktree = checkouts ? activeCheckout : "";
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

  // Each parent's gitlink rows, shown on the submodule header when that submodule is selected.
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

  const projectLabel = resolveTabGroupLabel(
    projectKey(projectRoot),
    savedLabels,
    basename(projectRoot),
  );
  const name = (path: string) => {
    if (checkouts && same(path, activeCheckout)) {
      const tree = worktrees[path];
      if (tree && !tree.isMain) return worktreeRowTitle(tree);
      return projectLabel;
    }
    return (
      childNames.get(projectKey(path)) ||
      resolveTabGroupLabel(projectKey(path), savedLabels, basename(path))
    );
  };

  const actOnPointer = async (
    parent: string,
    file: GitChangedFile,
    action: "stage" | "unstage",
  ) => {
    if (action === "stage") await gitStageFile(parent, file.relative);
    else await gitUnstageFile(parent, file.relative);
    setPointers((current) => {
      const entry = current[parent];
      if (!entry) return current;
      const updated = entry.files.map((item) =>
        projectKey(item.path) === projectKey(file.path)
          ? { ...item, staged: action === "stage", unstaged: action !== "stage" }
          : item,
      );
      return { ...current, [parent]: { ...entry, files: updated } };
    });
    notifyGitChangedWith(parent, "index", { refresh: true });
  };

  const hasPointerFor = (path: string) =>
    Object.values(pointers).some((entry) =>
      entry.files.some((item) => projectKey(item.path) === projectKey(path)),
    );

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
            onAct={(action) => void actOnPointer(parent, file, action)}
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
  const selects = (path: string) => {
    if (!selectedCwd) return own(path);
    const selection = checkouts ? sessionCheckout(selectedCwd, paths) : selectedCwd;
    return !!selection && projectKey(path) === projectKey(selection);
  };

  const callbacks = (path: string) => ({
    onOpenFile: (file: string, kind: GitFileDiffKind, pin?: boolean) =>
      onOpen({ type: "diff", cwd: path, path: file, kind, pin }),
    onOpenInEditor: (file: string, pin?: boolean) =>
      onOpen({ type: "file", cwd: path, path: file, pin }),
    onOpenAllChanges: (kind: GitFileDiffKind) => onOpen({ type: "diff", cwd: path, kind }),
    onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) =>
      onOpen({ type: "commit", cwd: path, commit, pin }),
  });

  const refreshFocused = () => {
    onRefresh?.();
    notifyGitChangedWith(activeRepo, "checkout", { refresh: true });
  };
  const refreshDiscovery = () => {
    onRefresh?.();
    refresh();
    notifyGitChangedWith(activeRepo, "checkout", { refresh: true });
  };

  const multiRepo = allSections.length > 1;
  const observedStats = useObservedDiffStats(multiRepo ? allSections : []);
  const repoItems: RepositorySwitchItem[] = multiRepo
    ? allSections.map((path, index) => {
        const cachedIndex = peekDiffIndex(path);
        const stats = observedStats[index];
        const changes =
          stats?.files ??
          (cachedIndex ? cachedIndex.files.length + (cachedIndex.conflicts?.length ?? 0) : 0);
        const ahead = cachedIndex?.upstream ? cachedIndex.ahead : 0;
        const behind = cachedIndex?.upstream ? cachedIndex.behind : 0;
        const isPrimaryRoot =
          (checkouts && same(path, activeCheckout)) || (singleRepository && same(path, cwd));
        return {
          path,
          label: isPrimaryRoot ? projectLabel : name(path),
          branch: cachedIndex?.branch ?? undefined,
          changes,
          ahead,
          behind,
          hasPointer: hasPointerFor(path),
          omitActiveName: isPrimaryRoot,
        };
      })
    : [];

  // Two workspace folders can share a basename (e.g. api/dto and web/dto).
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const { label } of repoItems) {
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  for (const item of repoItems) {
    if (duplicates.has(item.label)) item.label = displayPath(item.path, cwd);
  }
  const usePopoverPicker = repoItems.length > INLINE_REPOSITORY_LIMIT;
  const activeIndex = repoItems.findIndex((item) => same(item.path, activeRepo));
  const activeItem = activeIndex >= 0 ? repoItems[activeIndex] : undefined;

  const renderSiblingPill = (item: RepositorySwitchItem) => (
    <Button
      key={item.path}
      variant="ghost"
      size="sm"
      motion="none"
      type="button"
      tooltip={item.path}
      data-repository-switch={item.path}
      className="shrink-0 gap-1"
      onClick={() => chooseRepo(item.path)}
    >
      <Text size="caption" tone="secondary" truncate className="max-w-24">
        {item.label}
      </Text>
      {item.changes > 0 ? <CheckoutStatus changes={item.changes} /> : null}
    </Button>
  );

  // Unified single-row header:
  // - 1 repo: no extra switcher (just BranchPicker + sync + actions).
  // - 2-3 repos: sibling pills inline beside the active repo's BranchPicker on one row.
  // - 4+ repos: compact searchable RepositoryPickerTrigger beside BranchPicker + dirty-repo rail.
  const headerBeforeBranch = !multiRepo ? undefined : usePopoverPicker ? (
    <RepositoryPickerTrigger items={repoItems} selectedPath={activeRepo} onSelect={chooseRepo} />
  ) : (
    <>
      {repoItems.slice(0, Math.max(0, activeIndex)).map(renderSiblingPill)}
      {activeItem && !activeItem.omitActiveName ? (
        <Tooltip label={activeItem.path} asChild>
          <Text
            as="span"
            size="caption"
            weight="medium"
            tone="primary"
            truncate
            className="max-w-24 shrink-0"
            data-repository-active={activeItem.path}
          >
            {activeItem.label}
          </Text>
        </Tooltip>
      ) : null}
    </>
  );

  const headerAfterBranch =
    !multiRepo || usePopoverPicker
      ? undefined
      : repoItems.slice(activeIndex + 1).map(renderSiblingPill);

  const belowHeader = usePopoverPicker ? (
    <DirtyRepositoryRail items={repoItems} selectedPath={activeRepo} onSelect={chooseRepo} />
  ) : undefined;

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      data-workspace-source-control={cwd}
      data-active-repository={activeRepo}
      data-single-repository={singleRepository && !multiRepo ? "true" : undefined}
    >
      {error && !connectionShownCentrally ? (
        <InlineError
          inset="row"
          className="shrink-0"
          details={error}
          retry={{ onRetry: refreshDiscovery, disabled: !enabled, label: t("Retry") }}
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
            <span>{t("Repositories found: {p0} (scan limited)", { p0: allSections.length })}</span>
          </Tooltip>
        </Text>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <GitChangesPanel
          key={activeRepo}
          cwd={activeRepo}
          submodules={submodulesOf(activeRepo)}
          pointer={pointerOf(activeRepo)}
          headerBeforeBranch={headerBeforeBranch}
          headerAfterBranch={headerAfterBranch}
          belowHeader={belowHeader}
          enabled={enabled}
          textHarness={textHarness}
          selectedPath={selects(activeRepo) ? selectedPath : undefined}
          selectedKind={selects(activeRepo) ? selectedKind : undefined}
          selectedSha={selects(activeRepo) ? selectedSha : undefined}
          checkout={
            checkouts
              ? {
                  onRefresh: refreshFocused,
                  onMissing: () => confirmGone(activeCheckout),
                }
              : undefined
          }
          {...callbacks(activeRepo)}
        />
      </div>
    </div>
  );
}
