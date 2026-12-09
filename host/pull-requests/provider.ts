import type {
  FilesViewed,
  MergeMethod,
  PrComment,
  PullRequestAction,
  PullRequestActivity,
  PullRequestCapabilities,
  PullRequestCheck,
  PullRequestDetail,
  PullRequestDiff,
  PullRequestRef,
  PullRequestSnapshot,
  PullRequestsResult,
  ReactionContent,
  ReviewDraftComment,
  ReviewVerdict,
} from "../../src/shared/model/host-contracts/pull-requests";

export type { PullRequestCapabilities } from "../../src/shared/model/host-contracts/pull-requests";

/** Who waits for a call: the owner on screen, or the background poll (stops earlier on quota). */
export type ProviderCallOptions = { signal?: AbortSignal; mode?: "interactive" | "background" };

/** A per-ref read failure; `error` is a `PULL_REQUEST_<REASON>:` message. */
export type RefError = { ref: PullRequestRef; error: string };

/** What the poll compares between reads; see `PullRequestProvider.fingerprints`. */
export type PullRequestFingerprint = {
  ref: PullRequestRef;
  state: PullRequestSnapshot["state"];
  headSha: string;
  /** Changes when state, merge standing, head or check counts change: reread detail + checks. */
  status: string;
  /** Changes when a comment, review or review thread is added or edited: reread activity. */
  remarks: string;
};

export type CheckLog = PullRequestsResult<"pullRequests.checkLog">;
export type RerunResult = PullRequestsResult<"pullRequests.checksRerun">;
export type ThreadComments = PullRequestsResult<"pullRequests.threadComments">;
export type ReviewerCandidate = NonNullable<
  PullRequestsResult<"pullRequests.reviewers">["candidates"]
>[number];
export type Label = { name: string; color: string };

export type CreatePullRequestInput = {
  repo: string;
  title: string;
  body: string;
  base: string;
  /** `branch`, or `owner:branch` for a fork. */
  head: string;
  draft?: boolean;
  labels?: string[];
};

/** One row of a repository's pull request search. */
export type PullRequestListItem = {
  ref: PullRequestRef;
  url: string;
  title: string;
  state: PullRequestSnapshot["state"];
  isDraft: boolean;
  author?: string;
  headBranch: string;
  baseBranch: string;
  updatedAt: string;
  reviewDecision: PullRequestSnapshot["reviewDecision"];
};

export type ListPullRequestsInput = {
  repo: string;
  state: PullRequestSnapshot["state"] | "all";
  /** The signed-in viewer's part in the pull request. */
  involvement?: "author" | "assignee" | "review-requested" | "mentioned" | "involved";
  /** Free search text; qualifiers that leave the repository are refused by the caller. */
  query?: string;
  first: number;
  after?: string;
};

/** Every read and write the pull request service needs from a code host. */
export interface PullRequestProvider {
  readonly capabilities: PullRequestCapabilities;
  /** Snapshots in `refs` order; a failed ref comes back as `RefError`. */
  snapshots(
    refs: readonly PullRequestRef[],
    options?: ProviderCallOptions,
  ): Promise<(PullRequestSnapshot | RefError)[]>;
  /** The newest pull request whose head is `branch` (open ones first), or null. */
  forBranch(
    repo: string,
    branch: string,
    options?: ProviderCallOptions & { headOwner?: string },
  ): Promise<PullRequestSnapshot | null>;
  detail(ref: PullRequestRef, options?: ProviderCallOptions): Promise<PullRequestDetail>;
  /** The head commit's checks over REST (ETag reads cost no quota); `required` names from detail. */
  checks(
    ref: PullRequestRef,
    headSha: string,
    required: ReadonlySet<string>,
    options?: ProviderCallOptions,
  ): Promise<PullRequestCheck[]>;
  activity(ref: PullRequestRef, options?: ProviderCallOptions): Promise<PullRequestActivity>;
  threadComments(
    ref: PullRequestRef,
    threadId: string,
    cursor: string,
    options?: ProviderCallOptions,
  ): Promise<ThreadComments>;
  /** Fingerprints in `refs` order, 25 pull requests per request. */
  fingerprints(
    refs: readonly PullRequestRef[],
    options?: ProviderCallOptions,
  ): Promise<(PullRequestFingerprint | RefError)[]>;
  /** The whole pull request's diff, or one commit's (`commit`, 40 hex). */
  diff(
    ref: PullRequestRef,
    target?: { commit?: string },
    options?: ProviderCallOptions,
  ): Promise<PullRequestDiff>;
  /** The diff between two commits of the repository (three-dot), both 40 hex. */
  compareDiff(
    ref: PullRequestRef,
    base: string,
    head: string,
    options?: ProviderCallOptions,
  ): Promise<PullRequestDiff>;
  filesViewed(ref: PullRequestRef, options?: ProviderCallOptions): Promise<FilesViewed>;
  setFilesViewed(
    ref: PullRequestRef,
    files: readonly { path: string; viewed: boolean }[],
    options?: ProviderCallOptions,
  ): Promise<FilesViewed>;
  checkLog(
    ref: PullRequestRef,
    check: PullRequestCheck,
    tailLines?: number,
    options?: ProviderCallOptions,
  ): Promise<CheckLog>;
  /** Reruns `checks`; with `failedOnly` reruns the failed jobs of their workflow runs. */
  rerunChecks(
    ref: PullRequestRef,
    checks: readonly PullRequestCheck[],
    failedOnly: boolean,
    options?: ProviderCallOptions,
  ): Promise<RerunResult>;
  /** Changes the pull request's state. The caller rereads detail afterwards. */
  action(
    ref: PullRequestRef,
    action: PullRequestAction,
    input: { expectedHeadSha: string; method?: MergeMethod },
    options?: ProviderCallOptions,
  ): Promise<void>;
  comment(
    ref: PullRequestRef,
    body: string,
    threadId?: string,
    options?: ProviderCallOptions,
  ): Promise<PrComment>;
  resolveThread(
    ref: PullRequestRef,
    threadId: string,
    resolved: boolean,
    options?: ProviderCallOptions,
  ): Promise<{ threadId: string; isResolved: boolean }>;
  reaction(
    ref: PullRequestRef,
    subjectId: string,
    content: ReactionContent,
    op: "add" | "remove",
    options?: ProviderCallOptions,
  ): Promise<{ subjectId: string; content: ReactionContent; reacted: boolean }>;
  reviewerCandidates(
    ref: PullRequestRef,
    query?: string,
    options?: ProviderCallOptions,
  ): Promise<ReviewerCandidate[]>;
  /** Requests or withdraws reviews; `org/slug` values are teams. The caller rereads detail. */
  setReviewers(
    ref: PullRequestRef,
    op: "add" | "remove",
    values: readonly string[],
    options?: ProviderCallOptions,
  ): Promise<void>;
  labelCandidates(
    ref: PullRequestRef,
    query?: string,
    options?: ProviderCallOptions,
  ): Promise<Label[]>;
  /** Adds or removes labels; returns the pull request's labels afterwards. */
  setLabels(
    ref: PullRequestRef,
    op: "add" | "remove",
    values: readonly string[],
    options?: ProviderCallOptions,
  ): Promise<Label[]>;
  /** Posts a review on `expectedHeadSha`; `HEAD_MOVED` when the head is newer. */
  submitReview(
    ref: PullRequestRef,
    review: {
      expectedHeadSha: string;
      verdict: ReviewVerdict;
      body: string;
      comments?: readonly ReviewDraftComment[];
    },
    options?: ProviderCallOptions,
  ): Promise<{ reviewId: string; url?: string }>;
  createPullRequest(
    input: CreatePullRequestInput,
    options?: ProviderCallOptions,
  ): Promise<{ ref: PullRequestRef; url: string; labelError?: string }>;
  /** A page of the repository's pull requests, most recently updated first. */
  listPullRequests(
    input: ListPullRequestsInput,
    options?: ProviderCallOptions,
  ): Promise<{ items: PullRequestListItem[]; total: number; nextCursor?: string }>;
  /** Changes the title and/or body. The caller rereads detail afterwards. */
  editPullRequest(
    ref: PullRequestRef,
    input: { title?: string; body?: string },
    options?: ProviderCallOptions,
  ): Promise<void>;
  quota(): {
    resources: { resource: string; remaining: number; limit: number; resetAt: number }[];
    pausedUntil?: number;
  };
}
