import type { PrObservation, PrReader } from "../assistant/work/assistant-pr-watch";
import type { PullRequestSnapshot } from "../../src/shared/model/host-contracts/pull-requests";
import type { PullRequestGit } from "./pull-request-git";
import { isRepositoryName } from "./pull-request-ref";
import type { PullRequestService } from "./pull-request-service";

const DECISIONS: Record<NonNullable<PullRequestSnapshot["reviewDecision"]>, string> = {
  approved: "APPROVED",
  "changes-requested": "CHANGES_REQUESTED",
  "review-required": "REVIEW_REQUIRED",
};

/** The Room's view of one pull request snapshot (upper-case states, as `gh` reported them). */
export function assistantObservation(snapshot: PullRequestSnapshot): PrObservation {
  return {
    state: snapshot.state.toUpperCase(),
    merged: snapshot.state === "merged",
    checks: snapshot.checks.state,
    ...(snapshot.reviewDecision ? { reviewDecision: DECISIONS[snapshot.reviewDecision] } : {}),
    ...(snapshot.title ? { title: snapshot.title } : {}),
  };
}

/**
 * Reads pull requests for the Room's Host-level watches through the pull request service
 * (one cache and GitHub client with every other reader). Read-only by construction.
 */
export function servicePrReader(
  service: Pick<PullRequestService, "snapshots">,
  git: Pick<PullRequestGit, "githubRemotes">,
  projectCwd: (projectId: string) => Promise<string>,
): PrReader {
  return {
    async repoOf(projectId) {
      const remotes = await git.githubRemotes(await projectCwd(projectId));
      const repo = remotes.upstream ?? remotes.origin;
      if (!repo) throw new Error("This project has no GitHub remote.");
      return repo;
    },
    async view(projectId, repo, number) {
      if (!isRepositoryName(repo)) throw new Error("repo must be owner/name.");
      const [read] = (await service.snapshots(projectId, [{ host: "github.com", repo, number }]))
        .snapshots;
      if (!read) throw new Error("GitHub returned no pull request.");
      if ("error" in read) throw new Error(read.error);
      return assistantObservation(read);
    },
  };
}
