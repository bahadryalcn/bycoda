import { useT } from "../../shared/i18n";
import { useT as useGitT } from "../../shared/i18n/git";
import { useChangeTotals } from "../../features/source-control/hooks/useChangeTotals";
import { useProjectWorktrees } from "../../features/source-control/hooks/useProjectWorktrees";
import {
  checkoutTitleWith,
  folderName,
  sessionCheckout,
} from "../../features/source-control/model/checkoutSelection";
import type { WorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import { isListedWorktree } from "../../features/source-control/model/worktreeRows";
import type { Worktree } from "../../features/source-control/model/worktrees";
import { sameProjectPath } from "../../features/projects/model/recents";
import type { ChangeScope } from "./ChangesTabTooltip";

/**
 * Changes tab totals for explicit workspace repositories or the active worktree.
 * In a single project, follows the sidebar header's focused worktree
 * and otherwise uses the session/primary checkout, matching the single worktree shown in
 * Source Control without walking other worktrees on disk.
 */
export function useCheckoutChangeStats({
  gitRoot,
  repositoryPaths,
  focus,
  active,
}: {
  gitRoot: string;
  /** Workspace repositories; the worktree scope only applies without them. */
  repositoryPaths: readonly string[] | undefined;
  /** The sidebar header's active worktree; undefined defaults to the primary checkout. */
  focus: WorktreeFocus | undefined;
  /** The panel is visible and the sidebar available. */
  active: boolean;
}) {
  const t = useT();
  const gitT = useGitT();
  const scopeEnabled = active && !repositoryPaths?.length;
  const { data: worktreeData } = useProjectWorktrees(gitRoot, scopeEnabled);
  const trees: Worktree[] = [];
  if (scopeEnabled) {
    for (const tree of worktreeData?.worktrees ?? []) {
      if (!isListedWorktree(tree)) continue;
      if (trees.some((entry) => sameProjectPath(entry.path, tree.path))) continue;
      trees.push(tree);
    }
  }
  const worktrees = trees.length > 1 ? trees : null;
  const paths = worktrees?.map((tree) => tree.path) ?? [];
  const focusedTree =
    worktrees && focus
      ? worktrees.find((tree) => sameProjectPath(tree.path, focus.path))
      : undefined;
  const sessionPath = worktrees ? sessionCheckout(gitRoot, paths) : undefined;
  const tree =
    focusedTree ??
    (sessionPath
      ? worktrees?.find((entry) => sameProjectPath(entry.path, sessionPath))
      : undefined) ??
    worktrees?.find((entry) => entry.isMain) ??
    worktrees?.[0];
  const roots = repositoryPaths?.length ? repositoryPaths : [tree?.path ?? gitRoot];
  const totals = useChangeTotals(roots, active, false, roots.length === 1 ? roots[0] : undefined);
  const changeStats = totals.ready ? totals.stats : null;
  const changeScope = ((): ChangeScope | null => {
    if (!tree) return null;
    const own = sessionCheckout(gitRoot, paths);
    return {
      title: checkoutTitleWith(tree, gitT),
      folder: folderName(tree.path),
      branch: !!tree.branch,
      session: !!own && sameProjectPath(own, tree.path),
    };
  })();
  const changeScopeLabel = changeScope
    ? [changeScope.title, changeScope.folder, changeScope.session ? t("This session") : ""]
        .filter(Boolean)
        .join(" · ")
    : "";

  return {
    changeStats,
    changeScope,
    changeScopeLabel,
    includesNestedRepositories: totals.hasNestedRepositories,
  };
}
