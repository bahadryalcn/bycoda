import {
  PULL_REQUEST_LIMITS,
  type ChecksSummary,
  type PullRequestSnapshot,
  type SessionPullRequestLink,
} from "../../../shared/model/host-contracts/pull-requests";
import { linkHolds } from "./watchHolding";

type WorkItem = { kind: "issue" | "pr"; repo: string; number: number; url: string };

/**
 * A session's compact view of one linked pull request, derived on the client from the
 * project's `pullRequests.links`. It is not a wire shape: session rows never carry it, because
 * installed clients parse rows strictly.
 */
export type SessionPullRequestSummary = {
  linkId: string;
  repo: string;
  number: number;
  url: string;
  /** Absent until the Host has read the pull request once. */
  state?: PullRequestSnapshot["state"];
  isDraft?: boolean;
  checks?: ChecksSummary;
  stale?: boolean;
  source: SessionPullRequestLink["source"];
  watching: boolean;
  /** The watch keeps the session waiting (composer line and wake source). */
  holding: boolean;
};

/** The badge summary of one link. */
export function linkSummary(link: SessionPullRequestLink): SessionPullRequestSummary {
  const snapshot = link.snapshot;
  return {
    linkId: link.id,
    repo: link.ref.repo,
    number: link.ref.number,
    url: link.url,
    ...(snapshot
      ? {
          state: snapshot.state,
          isDraft: snapshot.isDraft,
          checks: snapshot.checks,
          ...(snapshot.stale ? { stale: true } : {}),
        }
      : {}),
    source: link.source,
    watching: !!link.watch,
    holding: linkHolds(link),
  };
}

/** Summaries per session of a project's links, newest link first, at most 10 per session. */
export function sessionSummaries(
  links: readonly SessionPullRequestLink[],
): Map<string, SessionPullRequestSummary[]> {
  const newestFirst = [...links].sort(
    (a, b) => b.linkedAt - a.linkedAt || a.id.localeCompare(b.id),
  );
  const result = new Map<string, SessionPullRequestSummary[]>();
  for (const link of newestFirst) {
    const list = result.get(link.sessionId) ?? [];
    if (list.length >= PULL_REQUEST_LIMITS.perMessage) continue;
    list.push(linkSummary(link));
    result.set(link.sessionId, list);
  }
  return result;
}

/** What a session row's badge reads: the row's link and the session's link summaries. */
export type SessionBadgeSource = {
  linkedWorkItem?: WorkItem;
  /** The session's entry of `sessionSummaries`, filled by the caller from the links read. */
  pullRequests?: readonly SessionPullRequestSummary[];
};

/** What the row badge shows and opens; `pullRequest` is absent for an issue. */
export type SessionBadgeItem = {
  item: WorkItem;
  pullRequest?: SessionPullRequestSummary;
};

/** Whether a summary is the pull request `repo#number` (GitHub names are case-insensitive). */
export function isSamePullRequest(
  summary: { repo: string; number: number },
  ref: { repo: string; number: number },
): boolean {
  return summary.number === ref.number && summary.repo.toLowerCase() === ref.repo.toLowerCase();
}

/**
 * The work item a session row's badge shows. The user's own link wins (an issue stays an
 * issue); a linked pull request gains its summary for state and checks. A session without a
 * link shows its newest linked pull request, so pull requests the agent linked appear too.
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
