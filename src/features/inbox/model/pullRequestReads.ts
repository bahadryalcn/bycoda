import type {
  PullRequestActivity,
  PullRequestDetail,
  PullRequestDiff,
  PullRequestRef,
} from "../../pull-requests/public/panel";
import type { PullRequestSnapshot } from "../../pull-requests/public/snapshot";
import type {
  GithubPrDiff,
  GithubWorkItem,
  GithubWorkItemComment,
  GithubWorkItemDetails,
  GithubWorkItemThread,
} from "./githubTasks";

/**
 * GitHub pull requests are read through the Host's pull request service; these adapters give
 * its answers the shapes the Inbox panel already renders, as the native GitHub reads did.
 */

/** The Host reference of a github.com pull request, or undefined when `repo` is not `owner/name`. */
export function githubPullRequestRef(repo: string, number: number): PullRequestRef | undefined {
  const name = repo.trim();
  if (!/^[^/\s]+\/[^/\s]+$/.test(name) || !Number.isInteger(number) || number < 1) return undefined;
  return { host: "github.com", repo: name, number };
}

/** GitHub's GraphQL spelling (`CHANGES_REQUESTED`), which the panel's labels read. */
const REVIEW_DECISIONS = {
  approved: "APPROVED",
  "changes-requested": "CHANGES_REQUESTED",
  "review-required": "REVIEW_REQUIRED",
} as const;
const REVIEW_STATES = {
  approved: "APPROVED",
  "changes-requested": "CHANGES_REQUESTED",
  commented: "COMMENTED",
  dismissed: "DISMISSED",
  pending: "PENDING",
} as const;

function reviewDecision(detail: PullRequestDetail | undefined): string {
  return detail?.reviewDecision ? REVIEW_DECISIONS[detail.reviewDecision] : "";
}

export function detailsFromPullRequest(detail: PullRequestDetail): GithubWorkItemDetails {
  return {
    headRefOid: detail.headSha,
    body: detail.body,
    author: detail.author?.login ?? "",
    ...(detail.author?.avatarUrl ? { authorAvatarUrl: detail.author.avatarUrl } : {}),
    baseRefName: detail.baseBranch,
    headRefName: detail.headBranch,
    reviewDecision: reviewDecision(detail),
  };
}

type HostComment = PullRequestActivity["comments"][number];

function comment(
  entry: HostComment,
  kind: string,
  thread?: { id: string; path: string; line: number | null; resolved: boolean },
): GithubWorkItemComment {
  return {
    id: entry.id,
    kind,
    author: entry.author.login,
    ...(entry.author.avatarUrl ? { authorAvatarUrl: entry.author.avatarUrl } : {}),
    body: entry.body,
    createdAt: entry.createdAt,
    url: entry.url,
    state: entry.kind === "review" && entry.reviewState ? REVIEW_STATES[entry.reviewState] : "",
    path: entry.path ?? thread?.path ?? "",
    line: entry.line ?? thread?.line ?? null,
    resolved: thread?.resolved ?? false,
    threadId: thread?.id ?? "",
    replies: [],
  };
}

/** Pending reviews and empty "commented" reviews carry nothing to read, as before. */
function shownReview(entry: HostComment): boolean {
  if (entry.kind !== "review") return true;
  if (entry.reviewState === "pending") return false;
  return entry.reviewState !== "commented" || entry.body.trim().length > 0;
}

/**
 * Comments, reviews and review threads as one oldest-first discussion; a thread is its first
 * comment with the rest as replies. Branch names and the review decision come from `detail`.
 */
export function threadFromActivity(
  activity: PullRequestActivity,
  /** `owner/name`, for commit links. */
  repo: string,
  detail: PullRequestDetail | undefined,
): GithubWorkItemThread {
  const comments: GithubWorkItemComment[] = activity.comments
    .filter(shownReview)
    .map((entry) =>
      comment(
        entry,
        entry.kind === "review"
          ? "review"
          : entry.kind === "review-comment"
            ? "review_comment"
            : "comment",
      ),
    );
  for (const thread of activity.reviewThreads) {
    const place = {
      id: thread.id,
      path: thread.path,
      line: thread.line,
      resolved: thread.isResolved,
    };
    const [first, ...rest] = thread.comments.map((entry) =>
      comment(entry, "review_comment", place),
    );
    if (first) comments.push({ ...first, replies: rest });
  }
  comments.sort((a, b) =>
    a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? -1 : 1,
  );
  return {
    comments,
    commits: activity.commits.map((commit) => ({
      oid: commit.oid,
      messageHeadline: commit.headline,
      author: commit.authors[0] ?? "",
      committedDate: commit.committedAt,
      url: `https://github.com/${repo}/commit/${commit.oid}`,
    })),
    truncated: activity.truncated,
    reviewDecision: reviewDecision(detail),
    baseRefName: detail?.baseBranch ?? "",
    headRefName: detail?.headBranch ?? "",
  };
}

export function diffFromPullRequest(diff: PullRequestDiff): GithubPrDiff {
  let additions = 0;
  let deletions = 0;
  for (const file of diff.files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return {
    headOid: diff.headSha,
    additions,
    deletions,
    files: diff.files.map((file) => ({
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
    })),
    patch: diff.patch,
    truncated: diff.truncated,
  };
}

/** The fields a snapshot knows; labels and assignees stay with the item they are laid over. */
export function workItemFromSnapshot(
  snapshot: PullRequestSnapshot,
  base?: GithubWorkItem,
): GithubWorkItem {
  return {
    ...(base ?? { labels: [], assignees: [] }),
    kind: "pr",
    number: snapshot.ref.number,
    repo: base?.repo ?? snapshot.ref.repo,
    title: snapshot.title,
    url: snapshot.url,
    state: snapshot.state,
    draft: snapshot.isDraft,
    updatedAt: snapshot.updatedAt,
  };
}

/** A snapshot newer than (or as new as) the item it would replace. */
export function snapshotIsCurrent(snapshot: PullRequestSnapshot, updatedAt: string): boolean {
  const live = Date.parse(snapshot.updatedAt);
  const known = Date.parse(updatedAt);
  return Number.isFinite(live) && (!Number.isFinite(known) || live >= known);
}
