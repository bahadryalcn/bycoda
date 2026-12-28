import { pathKey } from "../../../shared/lib/paths";
import { checkoutRepositoryPaths, sessionCheckout } from "../model/checkoutSelection";
import { totalChangedFiles } from "../model/worktreeScope";
import { peekDiscoveredRepositories, useGitSubmodules } from "./useGitSubmodules";
import { useProjectsDiffStats } from "./useProjectDiffStats";

/**
 * Uncommitted files of the given worktree roots and the separate repositories inside them:
 * the same sections the Changes panel lists, so the tab badge, the picker's "All repositories"
 * chip and the section chips agree. `byRoot` sums each root with its nested repositories.
 *
 * Uses fast gitlink discovery plus any already-cached nested-repository inventory so opening
 * the sidebar or worktree picker never launches deep directory walks across worktrees.
 */
export function useChangeTotals(
  roots: readonly string[],
  enabled: boolean,
  includeRepositories = false,
  activeCheckout?: string,
) {
  const { modules: discovered } = useGitSubmodules(
    roots,
    enabled && roots.length > 0,
    includeRepositories,
  );
  const modules: Record<string, readonly string[]> = {};
  for (const root of roots) {
    const cached = includeRepositories ? undefined : peekDiscoveredRepositories(root);
    const links = discovered[root] ?? [];
    modules[root] = cached ? [...new Set([...cached, ...links])] : links;
  }
  const repositories = checkoutRepositoryPaths(roots, modules);
  const stats = useProjectsDiffStats(
    repositories,
    enabled && repositories.length > 0,
    activeCheckout,
  );
  const ready = stats.length === repositories.length && stats.every(Boolean);
  const byRoot = new Map<string, number>();
  const sum = { files: 0, additions: 0, deletions: 0 };
  repositories.forEach((repository, index) => {
    const item = stats[index];
    if (!item) return;
    sum.files += item.files;
    sum.additions += item.additions;
    sum.deletions += item.deletions;
    const root = sessionCheckout(repository, roots) ?? repository;
    byRoot.set(pathKey(root), (byRoot.get(pathKey(root)) ?? 0) + item.files);
  });
  return {
    ready,
    total: totalChangedFiles(stats.map((item) => item?.files)),
    stats: sum,
    byRoot,
    hasNestedRepositories: repositories.length > roots.length,
  };
}
