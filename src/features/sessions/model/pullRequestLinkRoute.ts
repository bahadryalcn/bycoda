import { discoverGithubRepositories } from "../../inbox/public/githubStatus";
import { pullRequestsServed } from "../../pull-requests/public/snapshot";

/**
 * Whether a GitHub pull request link in a chat opens in the session's pull request panel: the
 * chat has a project, the project's Host serves pull requests, and the link names one of the
 * project's GitHub repositories (its own or the upstream it forks). Projectless chats, remote
 * checkouts (no local `gh`) and other repositories keep the link's usual target.
 */
export async function pullRequestOpensInPanel(
  cwd: string | undefined,
  repo: string,
): Promise<boolean> {
  if (!cwd || cwd === "~") return false;
  const [served, repositories] = await Promise.all([
    pullRequestsServed(cwd),
    discoverGithubRepositories(cwd).catch((): string[] => []),
  ]);
  const wanted = repo.toLowerCase();
  return served && repositories.some((repository) => repository.toLowerCase() === wanted);
}
