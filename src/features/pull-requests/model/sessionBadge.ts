import type { SessionPullRequestSummary } from "../../../shared/model/host-contracts/pull-requests";

type WorkItem = { kind: "issue" | "pr"; repo: string; number: number; url: string };

/** What a session row carries for its badge: the user's link and the Host's PR summaries. */
export type SessionBadgeSource = {
  linkedWorkItem?: WorkItem;
  pullRequests?: readonly SessionPullRequestSummary[];
};

/** What the row badge shows and opens; `pullRequest` is absent for an issue. */
export type SessionBadgeItem = {
  item: WorkItem;
  pullRequest?: SessionPullRequestSummary;
};

/** Whether a summary is the pull request `repo#number` (GitHub names are case-insensitive). */
export function isSamePullRequest(
  summary: Pick<SessionPullRequestSummary, "repo" | "number">,
  ref: { repo: string; number: number },
): boolean {
  return summary.number === ref.number && summary.repo.toLowerCase() === ref.repo.toLowerCase();
}

/**
 * The work item a session row's badge shows. The user's own link wins (an issue stays an
 * issue); a linked pull request gains its Host summary for state and checks. A session without
 * a link shows its newest linked pull request, so pull requests the agent linked appear too.
 */
export function sessionBadgeItem(session: SessionBadgeSource): SessionBadgeItem | null {
  const linked = session.linkedWorkItem;
  const summaries = session.pullRequests ?? [];
  if (linked?.kind === "issue") return { item: linked };
  if (linked) {
    const pullRequest = summaries.find((summary) => isSamePullRequest(summary, linked));
    return pullRequest ? { item: linked, pullRequest } : { item: linked };
  }
  const newest = summaries[0];
  if (!newest) return null;
  return {
    item: { kind: "pr", repo: newest.repo, number: newest.number, url: newest.url },
    pullRequest: newest,
  };
}
