import type { GitHistoryCommit } from "../../../platform/tauri/fs";

const NONE: ReadonlySet<string> = new Set();

type Commit = Pick<GitHistoryCommit, "sha" | "parents" | "refs" | "head">;

/**
 * Loaded commits of the checked-out branch that its upstream does not have, or that no remote
 * branch has while the branch is unpublished. Git's own `ahead` count caps the result: when the
 * remote tip is not loaded yet, only the newest `ahead` commits count as unpushed.
 */
export function unpushedCommits(
  commits: readonly Commit[],
  upstream: string | null | undefined,
  ahead: number,
): ReadonlySet<string> {
  if (ahead <= 0) return NONE;
  const head = commits.find((commit) => commit.head);
  if (!head) return NONE;
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const reachable = (from: readonly string[]) => {
    const seen = new Set<string>();
    const queue = [...from];
    for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
      const commit = bySha.get(sha);
      if (!commit || seen.has(sha)) continue;
      seen.add(sha);
      queue.push(...commit.parents);
    }
    return seen;
  };
  const remoteTips = commits.filter((commit) =>
    commit.refs.some((ref) => ref.kind === "remote" && (!upstream || ref.name === upstream)),
  );
  const pushed = reachable(remoteTips.map((commit) => commit.sha));
  const branch = reachable([head.sha]);
  return new Set(
    commits
      .filter((commit) => branch.has(commit.sha) && !pushed.has(commit.sha))
      .slice(0, ahead)
      .map((commit) => commit.sha),
  );
}
