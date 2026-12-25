import { truncateCodeUnits } from "../../../src/shared/lib/text/truncate";
import { isoTimestamp } from "../../../src/shared/lib/time/timestamps";
import {
  PULL_REQUEST_LIMITS,
  pullRequestError,
  type ChecksSummary,
  type FilesViewed,
  type MergeMethod,
  type PrComment,
  type PrReviewThread,
  type PullRequestActivity,
  type PullRequestCapabilities,
  type PullRequestCheck,
  type PullRequestCheckStatus,
  type PullRequestDetail,
  type PullRequestDiff,
  type PullRequestRef,
  type PullRequestReviewer,
  type PullRequestSnapshot,
  type ReactionContent,
} from "../../../src/shared/model/host-contracts/pull-requests";
import type { CheckLog, PullRequestFingerprint, PullRequestListItem } from "../provider";
import { isRepositoryName, pullRequestUrl } from "../pull-request-ref";

/**
 * GitHub GraphQL and REST JSON → contract types. Pure: no I/O, no clock (callers pass
 * `observedAt`). Every string is clipped to its wire schema bound so a long title or check name
 * can never fail result validation.
 */

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const int = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const clip = (value: unknown, max: number): string => truncateCodeUnits(str(value), max);
/** A non-empty string within `max`, or undefined. */
const opt = (value: unknown, max: number): string | undefined => {
  const text = str(value);
  return text && text.length <= max ? text : text ? truncateCodeUnits(text, max) : undefined;
};
/** URLs are dropped instead of cut: a cut URL points somewhere else. */
const url = (value: unknown): string | undefined => {
  const text = str(value);
  return text && text.length <= 2_000 ? text : undefined;
};
const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

// --- Repository names ------------------------------------------------------------------------

/** `owner/name` of a ref, checked before it enters an API path. */
export function repoParts(repo: string): { owner: string; name: string } {
  const [owner = "", name = ""] = repo.split("/");
  if (!isRepositoryName(repo))
    throw pullRequestError(
      "FAILED",
      `Not a GitHub repository name: ${truncateCodeUnits(repo, 200)}`,
    );
  return { owner, name };
}

export const isSha = (value: string) => /^[0-9a-f]{40}$/i.test(value);

// --- Checks ----------------------------------------------------------------------------------

/** A GraphQL `CheckStatusState` + `CheckConclusionState` (or REST lower case) → contract status. */
export function checkRunStatus(status: unknown, conclusion: unknown): PullRequestCheckStatus {
  const state = str(status).toUpperCase();
  if (state === "IN_PROGRESS") return "running";
  if (state && state !== "COMPLETED") return "pending";
  switch (str(conclusion).toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
      return "failure";
    case "CANCELLED":
      return "cancelled";
    case "ACTION_REQUIRED":
      return "action-required";
    case "SKIPPED":
    case "STALE":
      return "skipped";
    case "NEUTRAL":
      return "neutral";
    default:
      return state === "COMPLETED" ? "neutral" : "pending";
  }
}

/** A commit status `StatusState` (or REST lower case) → contract status. */
export function statusContextStatus(state: unknown): PullRequestCheckStatus {
  switch (str(state).toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "ERROR":
      return "failure";
    default:
      return "pending";
  }
}

/** Actions log URLs name the run and the job: `/actions/runs/<run>/job/<job>`. */
function actionsIds(detailsUrl: string): { runId?: number; jobId?: number } {
  const match = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(detailsUrl);
  if (!match) return {};
  return { runId: positive(Number(match[1])), jobId: positive(Number(match[2])) };
}

const withOptional = <T extends object>(base: T, extra: Record<string, unknown>): T => {
  const result = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) result[key] = value;
  return result as T;
};

/** One GraphQL `StatusCheckRollupContext` (CheckRun or StatusContext) → check, or null. */
export function checkFromContext(node: unknown): PullRequestCheck | null {
  const item = obj(node);
  const typename = str(item.__typename);
  if (typename === "StatusContext" || (!typename && item.context !== undefined)) {
    const name = clip(item.context, 500);
    if (!name) return null;
    return withOptional<PullRequestCheck>(
      {
        id: truncateCodeUnits(`status:${name}`, 200),
        name,
        required: item.isRequired === true,
        status: statusContextStatus(item.state),
      },
      {
        url: url(item.targetUrl),
        startedAt: opt(item.createdAt, 64),
        description: opt(item.description, 2_000),
      },
    );
  }
  const name = clip(item.name, 500);
  const databaseId = positive(item.databaseId);
  if (!name || !databaseId) return null;
  const run = obj(obj(item.checkSuite).workflowRun);
  const runId = positive(run.databaseId);
  const detailsUrl = url(item.detailsUrl);
  return withOptional<PullRequestCheck>(
    {
      id: `check:${databaseId}`,
      name,
      required: item.isRequired === true,
      status: checkRunStatus(item.status, item.conclusion),
    },
    {
      workflow: opt(obj(run.workflow).name, 500),
      url: detailsUrl,
      // An Actions check run's database id is its job id.
      jobId: runId ? databaseId : undefined,
      runId,
      startedAt: opt(item.startedAt, 64),
      completedAt: opt(item.completedAt, 64),
    },
  );
}

/** The `statusCheckRollup.contexts` connection of `pullRequest.commits(last: 1)`. */
export function contextsConnection(pullRequest: unknown): {
  nodes: unknown[];
  hasNextPage: boolean;
  endCursor?: string;
} {
  const commit = obj(obj(list(obj(obj(pullRequest).commits).nodes)[0]).commit);
  const contexts = obj(obj(commit.statusCheckRollup).contexts);
  const page = obj(contexts.pageInfo);
  return {
    nodes: list(contexts.nodes),
    hasNextPage: page.hasNextPage === true,
    ...(str(page.endCursor) ? { endCursor: str(page.endCursor) } : {}),
  };
}

/** Checks of the rollup nodes, one per id (a later page never duplicates an earlier one). */
export function checksFromContexts(nodes: readonly unknown[]): PullRequestCheck[] {
  const seen = new Map<string, PullRequestCheck>();
  for (const node of nodes) {
    const check = checkFromContext(node);
    if (check && !seen.has(check.id)) seen.set(check.id, check);
  }
  return [...seen.values()].slice(0, 1_000);
}

/** Counts of a check list. Failed and cancelled checks fail; skipped and neutral pass. */
export function summarizeChecks(checks: readonly PullRequestCheck[]): ChecksSummary {
  let running = 0;
  let passed = 0;
  let failed = 0;
  let awaitingApproval = 0;
  let requiredTotal = 0;
  const failing: string[] = [];
  for (const check of checks) {
    if (check.required) requiredTotal += 1;
    switch (check.status) {
      case "pending":
      case "running":
        running += 1;
        break;
      case "action-required":
        awaitingApproval += 1;
        break;
      case "failure":
      case "cancelled":
        failed += 1;
        if (failing.length < PULL_REQUEST_LIMITS.failingNames && !failing.includes(check.name))
          failing.push(truncateCodeUnits(check.name, 200));
        break;
      default:
        passed += 1;
    }
  }
  const total = checks.length;
  const state: ChecksSummary["state"] =
    total === 0
      ? "none"
      : failed > 0
        ? "failing"
        : running > 0 || awaitingApproval > 0
          ? "pending"
          : "passing";
  return { state, total, running, passed, failed, awaitingApproval, requiredTotal, failing };
}

// --- Snapshot and detail ---------------------------------------------------------------------

const STATES = { OPEN: "open", CLOSED: "closed", MERGED: "merged" } as const;
const DECISIONS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  REVIEW_REQUIRED: "review-required",
} as const;
const MERGEABILITY = { MERGEABLE: "mergeable", CONFLICTING: "conflicting" } as const;
const MERGE_STATES = {
  CLEAN: "clean",
  BLOCKED: "blocked",
  BEHIND: "behind",
  DIRTY: "dirty",
  UNSTABLE: "unstable",
  DRAFT: "draft",
  HAS_HOOKS: "has-hooks",
} as const;
const METHODS = { MERGE: "merge", SQUASH: "squash", REBASE: "rebase" } as const;

const pick = <T extends string>(table: Record<string, T>, value: unknown): T | undefined =>
  table[str(value).toUpperCase()];

function actorOf(value: unknown): PullRequestSnapshot["author"] {
  const item = obj(value);
  const login = clip(item.login, 100);
  if (!login) return undefined;
  return withOptional(
    { login },
    { avatarUrl: url(item.avatarUrl), bot: str(item.__typename) === "Bot" ? true : undefined },
  );
}

/** A GraphQL pull request node (snapshot fields) and its checks → snapshot. */
export function parseSnapshot(
  ref: PullRequestRef,
  pullRequest: unknown,
  checks: readonly PullRequestCheck[],
  observedAt: number,
): PullRequestSnapshot {
  const pr = obj(pullRequest);
  if (!str(pr.url))
    throw pullRequestError("NOT_FOUND", `Pull request ${ref.repo}#${ref.number} was not found`);
  const autoMethod = pick(METHODS, obj(pr.autoMergeRequest).mergeMethod);
  return withOptional<PullRequestSnapshot>(
    {
      ref,
      url: url(pr.url) ?? pullRequestUrl(ref),
      title: clip(pr.title, 1_000),
      state: pick(STATES, pr.state) ?? "open",
      isDraft: pr.isDraft === true,
      headBranch: clip(pr.headRefName, 500),
      baseBranch: clip(pr.baseRefName, 500),
      headSha: clip(pr.headRefOid, 64),
      updatedAt: clip(pr.updatedAt, 64) || isoTimestamp(observedAt) || "1970-01-01T00:00:00.000Z",
      additions: int(pr.additions),
      deletions: int(pr.deletions),
      changedFiles: int(pr.changedFiles),
      reviewDecision: pick(DECISIONS, pr.reviewDecision) ?? null,
      mergeability: pick(MERGEABILITY, pr.mergeable) ?? "unknown",
      mergeState: pick(MERGE_STATES, pr.mergeStateStatus) ?? "unknown",
      checks: summarizeChecks(checks),
      observedAt: Math.max(0, Math.floor(observedAt)),
    },
    {
      author: actorOf(pr.author),
      autoMerge: autoMethod ? { method: autoMethod } : undefined,
      inMergeQueue: pr.mergeQueueEntry ? true : undefined,
    },
  );
}

/** A GraphQL `search` connection of pull requests → list rows (other node types dropped). */
export function parseSearch(search: unknown): {
  items: PullRequestListItem[];
  total: number;
  nextCursor?: string;
} {
  const connection = obj(search);
  const items: PullRequestListItem[] = [];
  for (const entry of list(connection.nodes)) {
    const node = obj(entry);
    const repo = str(obj(node.repository).nameWithOwner);
    const number = positive(node.number);
    if (!number || !isRepositoryName(repo)) continue;
    const ref: PullRequestRef = { host: "github.com", repo, number };
    const author = opt(obj(node.author).login, 100);
    items.push({
      ref,
      url: url(node.url) ?? pullRequestUrl(ref),
      title: clip(node.title, 1_000),
      state: pick(STATES, node.state) ?? "open",
      isDraft: node.isDraft === true,
      ...(author ? { author } : {}),
      headBranch: clip(node.headRefName, 500),
      baseBranch: clip(node.baseRefName, 500),
      updatedAt: clip(node.updatedAt, 64),
      reviewDecision: pick(DECISIONS, node.reviewDecision) ?? null,
    });
  }
  const page = obj(connection.pageInfo);
  const cursor = page.hasNextPage === true ? opt(page.endCursor, 500) : undefined;
  return { items, total: int(connection.issueCount), ...(cursor ? { nextCursor: cursor } : {}) };
}

const REVIEW_STATES = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
} as const;

function reviewersOf(pr: Json): PullRequestReviewer[] {
  const byLogin = new Map<string, PullRequestReviewer>();
  for (const node of list(obj(pr.latestReviews).nodes)) {
    const review = obj(node);
    const state = pick(REVIEW_STATES, review.state);
    const author = obj(review.author);
    const login = clip(author.login, 100);
    if (!state || !login) continue;
    byLogin.set(
      login,
      withOptional<PullRequestReviewer>(
        { login, kind: str(author.__typename) === "Bot" ? "bot" : "user", state },
        { avatarUrl: url(author.avatarUrl) },
      ),
    );
  }
  // A re-request after a review shows as requested: the reviewer owes a new look.
  for (const node of list(obj(pr.reviewRequests).nodes)) {
    const reviewer = obj(obj(node).requestedReviewer);
    const typename = str(reviewer.__typename);
    const login = clip(typename === "Team" ? reviewer.combinedSlug : reviewer.login, 100);
    if (!login) continue;
    byLogin.set(
      login,
      withOptional<PullRequestReviewer>(
        {
          login,
          kind: typename === "Team" ? "team" : typename === "Bot" ? "bot" : "user",
          state: "requested",
        },
        { avatarUrl: url(typename === "Team" ? reviewer.teamAvatarUrl : reviewer.avatarUrl) },
      ),
    );
  }
  return [...byLogin.values()].slice(0, 100);
}

const WRITE_PERMISSIONS = new Set(["WRITE", "MAINTAIN", "ADMIN"]);

/** `PullRequestCore` data plus every check page → detail. */
export function parseDetail(
  ref: PullRequestRef,
  data: unknown,
  checks: readonly PullRequestCheck[],
  observedAt: number,
  capabilities: PullRequestCapabilities,
): PullRequestDetail {
  const root = obj(data);
  const repository = obj(root.repository);
  const pr = obj(repository.pullRequest);
  const snapshot = parseSnapshot(ref, pr, checks, observedAt);
  const mergeMethods: MergeMethod[] = [];
  if (repository.mergeCommitAllowed === true) mergeMethods.push("merge");
  if (repository.squashMergeAllowed === true) mergeMethods.push("squash");
  if (repository.rebaseMergeAllowed === true) mergeMethods.push("rebase");
  // The viewer's default on GitHub leads the list; the rest keep their order.
  const preferred = mergeMethods.find(
    (method) => method.toUpperCase() === repository.viewerDefaultMergeMethod,
  );
  if (preferred) mergeMethods.sort((a, b) => Number(b === preferred) - Number(a === preferred));
  const removal = obj(list(obj(pr.mergeQueueRemovals).nodes)[0]);
  const behindBy = obj(obj(pr.baseRef).compare).behindBy;
  const labels = list(obj(pr.labels).nodes)
    .map((node) => ({ name: clip(obj(node).name, 200), color: clip(obj(node).color, 20) }))
    .filter((label) => label.name)
    .slice(0, 100);
  return withOptional<PullRequestDetail>(
    {
      ...snapshot,
      body: clip(pr.body, 65_536),
      createdAt: clip(pr.createdAt, 64) || snapshot.updatedAt,
      labels,
      reviewers: reviewersOf(pr),
      checkRuns: [...checks],
      mergeMethods,
      autoMergeAllowed: repository.autoMergeAllowed === true,
      viewer: {
        login: clip(obj(root.viewer).login, 100) || "unknown",
        canMerge: WRITE_PERMISSIONS.has(str(repository.viewerPermission).toUpperCase()),
        canUpdate: pr.viewerCanUpdate === true,
        didAuthor: pr.viewerDidAuthor === true,
        canUpdateBranch: pr.viewerCanUpdateBranch === true,
      },
      capabilities,
    },
    {
      mergedAt: opt(pr.mergedAt, 64),
      closedAt: opt(pr.closedAt, 64),
      mergedBy: opt(obj(pr.mergedBy).login, 100),
      behindBy: typeof behindBy === "number" ? int(behindBy) : undefined,
      mergeQueueRemoval:
        str(removal.id) && str(removal.createdAt)
          ? {
              id: clip(removal.id, 200),
              at: clip(removal.createdAt, 64),
              reason: clip(removal.reason, 500),
            }
          : undefined,
    },
  );
}

// --- Fingerprint -----------------------------------------------------------------------------

const counts = (value: unknown) =>
  list(value)
    .map((entry) => `${str(obj(entry).state)}=${int(obj(entry).count)}`)
    .sort()
    .join(",");

/** One aliased `PullRequestFingerprints` pull request node → the two compare strings. */
export function parseFingerprint(
  ref: PullRequestRef,
  pullRequest: unknown,
): PullRequestFingerprint {
  const pr = obj(pullRequest);
  if (!str(pr.state))
    throw pullRequestError("NOT_FOUND", `Pull request ${ref.repo}#${ref.number} was not found`);
  const contexts = obj(
    obj(obj(obj(list(obj(pr.commits).nodes)[0]).commit).statusCheckRollup).contexts,
  );
  const comments = obj(pr.comments);
  const reviews = obj(pr.reviews);
  const status = [
    str(pr.state),
    pr.isDraft === true ? "draft" : "ready",
    str(pr.mergeable),
    str(pr.mergeStateStatus),
    str(pr.reviewDecision),
    str(pr.headRefOid),
    pr.isInMergeQueue === true ? "queued" : "",
    str(obj(pr.autoMergeRequest).mergeMethod),
    String(int(obj(pr.mergeQueueRemovals).filteredCount)),
    counts(contexts.checkRunCountsByState),
    counts(contexts.statusContextCountsByState),
  ].join("|");
  const remarks = [
    int(comments.totalCount),
    str(obj(list(comments.nodes)[0]).updatedAt),
    int(reviews.totalCount),
    str(obj(list(reviews.nodes)[0]).updatedAt),
    int(obj(pr.reviewThreads).totalCount),
  ].join("|");
  return {
    ref,
    state: pick(STATES, pr.state) ?? "open",
    headSha: clip(pr.headRefOid, 64),
    status,
    remarks,
  };
}

// --- Activity --------------------------------------------------------------------------------

const REACTIONS = new Set<string>([
  "THUMBS_UP",
  "THUMBS_DOWN",
  "LAUGH",
  "HOORAY",
  "CONFUSED",
  "HEART",
  "ROCKET",
  "EYES",
]);
const REVIEW_COMMENT_STATES = { ...REVIEW_STATES, PENDING: "pending" } as const;

function reactionsOf(value: unknown): PrComment["reactions"] {
  const reactions = list(value)
    .map((group) => obj(group))
    .filter((group) => REACTIONS.has(str(group.content)) && int(obj(group.reactors).totalCount) > 0)
    .map((group) => ({
      content: str(group.content) as ReactionContent,
      count: int(obj(group.reactors).totalCount),
      viewerReacted: group.viewerHasReacted === true,
    }));
  return reactions.length ? reactions.slice(0, 8) : undefined;
}

const GHOST = { login: "ghost" };

/** One IssueComment, PullRequestReview or PullRequestReviewComment node → comment, or null. */
export function parseComment(node: unknown, kind: PrComment["kind"]): PrComment | null {
  const item = obj(node);
  const id = clip(item.id, 200);
  const commentUrl = url(item.url);
  const createdAt = opt(item.submittedAt, 64) ?? opt(item.createdAt, 64);
  if (!id || !commentUrl || !createdAt) return null;
  const editedAt = opt(item.lastEditedAt, 64);
  return withOptional<PrComment>(
    {
      id,
      kind,
      author: actorOf(item.author) ?? GHOST,
      body: clip(item.body, 65_536),
      createdAt,
      url: commentUrl,
      canEdit: item.viewerCanUpdate === true,
    },
    {
      editedAt,
      path: kind === "review-comment" ? opt(item.path, 4_096) : undefined,
      line: kind === "review-comment" ? positive(item.line) : undefined,
      reviewState: kind === "review" ? pick(REVIEW_COMMENT_STATES, item.state) : undefined,
      reactions: reactionsOf(item.reactionGroups),
    },
  );
}

/** One PullRequestReviewThread node → thread, or null without a path. */
export function parseThread(node: unknown): PrReviewThread | null {
  const item = obj(node);
  const id = clip(item.id, 200);
  const path = opt(item.path, 4_096);
  if (!id || !path) return null;
  const connection = obj(item.comments);
  const page = obj(connection.pageInfo);
  const comments = list(connection.nodes)
    .map((comment) => parseComment(comment, "review-comment"))
    .filter((comment): comment is PrComment => comment !== null)
    .slice(-100);
  return withOptional<PrReviewThread>(
    {
      id,
      path,
      line: positive(item.line) ?? null,
      side: str(item.diffSide).toUpperCase() === "LEFT" ? "old" : "new",
      isResolved: item.isResolved === true,
      isOutdated: item.isOutdated === true,
      comments,
      canResolve: item.viewerCanResolve === true || item.viewerCanUnresolve === true,
    },
    // The thread holds its newest comments; the cursor names the earlier ones.
    { nextCursor: page.hasPreviousPage === true ? opt(page.startCursor, 500) : undefined },
  );
}

/** Every page of a `PullRequestActivity` read, merged. */
export type ActivityPages = {
  commits: unknown;
  comments: unknown[];
  reviews: unknown[];
  threads: unknown[];
  commentTotal: number;
  reviewTotal: number;
  /** A connection had more than the page budget allowed. */
  truncated: boolean;
};

/** Merged activity pages → activity. A review appears only with a body or a verdict. */
export function parseActivity(pages: ActivityPages): PullRequestActivity {
  const comments: PrComment[] = [];
  for (const node of pages.comments) {
    const comment = parseComment(node, "issue-comment");
    if (comment) comments.push(comment);
  }
  for (const node of pages.reviews) {
    const review = parseComment(node, "review");
    if (!review || review.reviewState === "pending") continue;
    if (!review.body.trim() && review.reviewState === "commented") continue;
    comments.push(review);
  }
  comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const threads = pages.threads
    .map(parseThread)
    .filter((thread): thread is PrReviewThread => thread !== null);
  const threadComments = pages.threads.reduce<number>(
    (sum, thread) => sum + int(obj(obj(thread).comments).totalCount),
    0,
  );
  const commits = list(obj(pages.commits).nodes)
    .map((node) => obj(obj(node).commit))
    .filter((commit) => str(commit.oid) && str(commit.committedDate))
    .map((commit) => ({
      oid: clip(commit.oid, 64),
      headline: clip(commit.messageHeadline, 1_000),
      committedAt: clip(commit.committedDate, 64),
      authors: [
        ...new Set(
          list(obj(commit.authors).nodes)
            .map((author) => clip(obj(obj(author).user).login, 100) || clip(obj(author).name, 100))
            .filter(Boolean),
        ),
      ].slice(0, 20),
    }));
  const overflow = comments.length > 1_000 || threads.length > 1_000 || commits.length > 250;
  return {
    comments: comments.slice(-1_000),
    reviewThreads: threads.slice(0, 1_000),
    commits: commits.slice(-250),
    commentCount:
      pages.commentTotal + comments.filter((c) => c.kind === "review").length + threadComments,
    truncated: pages.truncated || overflow,
  };
}

// --- Files viewed ----------------------------------------------------------------------------

const VIEWED = { VIEWED: "viewed", UNVIEWED: "unviewed", DISMISSED: "changed" } as const;

/** `PullRequestFilesViewed` pages → files viewed; DISMISSED (changed since viewed) → `changed`. */
export function parseFilesViewed(
  headSha: string,
  nodes: readonly unknown[],
  truncated: boolean,
): FilesViewed {
  const files = nodes
    .map((node) => obj(node))
    .filter((node) => str(node.path) && str(node.path).length <= 4_096)
    .map((node) => ({
      path: str(node.path),
      state: pick(VIEWED, node.viewerViewedState) ?? "unviewed",
    }));
  return {
    headSha: clip(headSha, 64),
    truncated: truncated || files.length > 3_000,
    files: files.slice(0, 3_000),
  };
}

// --- REST: files and patches -----------------------------------------------------------------

type DiffFile = PullRequestDiff["files"][number];

/** REST `pulls/{n}/files`, `commits/{sha}` or `compare` file entries → diff files. */
export function parseRestFiles(entries: readonly unknown[]): DiffFile[] {
  const files: DiffFile[] = [];
  for (const entry of entries) {
    const item = obj(entry);
    const path = str(item.filename);
    if (!path || path.length > 4_096) continue;
    const previous = str(item.previous_filename);
    files.push(
      withOptional<DiffFile>(
        {
          path,
          status: clip(item.status, 40) || "modified",
          additions: int(item.additions),
          deletions: int(item.deletions),
        },
        {
          oldPath: previous && previous !== path && previous.length <= 4_096 ? previous : undefined,
          withheld: typeof item.patch === "string" ? undefined : true,
        },
      ),
    );
  }
  return files.slice(0, 3_000);
}

/**
 * A git-style patch built from REST file entries, for when GitHub refuses the whole diff (too
 * large). Files without a patch (binary, too large) are listed as withheld instead.
 */
export function patchFromFiles(entries: readonly unknown[]): string {
  const parts: string[] = [];
  for (const entry of entries) {
    const item = obj(entry);
    const path = str(item.filename);
    const patch = item.patch;
    if (!path || typeof patch !== "string") continue;
    const status = str(item.status);
    const oldPath = str(item.previous_filename) || path;
    const header = [`diff --git a/${oldPath} b/${path}`];
    if (status === "added") header.push("new file mode 100644", "--- /dev/null", `+++ b/${path}`);
    else if (status === "removed")
      header.push("deleted file mode 100644", `--- a/${oldPath}`, "+++ /dev/null");
    else {
      if (oldPath !== path) header.push(`rename from ${oldPath}`, `rename to ${path}`);
      header.push(`--- a/${oldPath}`, `+++ b/${path}`);
    }
    parts.push(`${header.join("\n")}\n${patch.endsWith("\n") ? patch : `${patch}\n`}`);
  }
  return parts.join("");
}

/** Cuts a patch at the last file boundary within the wire limit. */
export function capPatch(
  patch: string,
  max: number = PULL_REQUEST_LIMITS.patchChars,
): {
  patch: string;
  truncated: boolean;
} {
  if (patch.length <= max) return { patch, truncated: false };
  const boundary = patch.lastIndexOf("\ndiff --git ", max);
  const cut = boundary > 0 ? patch.substring(0, boundary + 1) : truncateCodeUnits(patch, max);
  return { patch: cut, truncated: true };
}

// --- REST: checks ----------------------------------------------------------------------------

/** REST `commits/{sha}/check-runs` entries → checks; `required` names come from the rollup. */
export function parseRestCheckRuns(
  entries: readonly unknown[],
  required: ReadonlySet<string>,
): PullRequestCheck[] {
  const checks: PullRequestCheck[] = [];
  for (const entry of entries) {
    const item = obj(entry);
    const id = positive(item.id);
    const name = clip(item.name, 500);
    if (!id || !name) continue;
    const detailsUrl = url(item.details_url) ?? url(item.html_url);
    const ids = str(obj(item.app).slug) === "github-actions" ? actionsIds(detailsUrl ?? "") : {};
    checks.push(
      withOptional<PullRequestCheck>(
        {
          id: `check:${id}`,
          name,
          required: required.has(name),
          status: checkRunStatus(item.status, item.conclusion),
        },
        {
          url: detailsUrl,
          jobId: ids.runId ? id : undefined,
          runId: ids.runId,
          startedAt: opt(item.started_at, 64),
          completedAt: opt(item.completed_at, 64),
          description: opt(obj(item.output).title, 2_000),
        },
      ),
    );
  }
  return checks;
}

/** REST `commits/{sha}/status` → status checks. */
export function parseRestStatuses(
  combined: unknown,
  required: ReadonlySet<string>,
): PullRequestCheck[] {
  return list(obj(combined).statuses)
    .map((entry) => obj(entry))
    .filter((item) => clip(item.context, 500))
    .map((item) => {
      const name = clip(item.context, 500);
      return withOptional<PullRequestCheck>(
        {
          id: truncateCodeUnits(`status:${name}`, 200),
          name,
          required: required.has(name),
          status: statusContextStatus(item.state),
        },
        {
          url: url(item.target_url),
          startedAt: opt(item.created_at, 64),
          description: opt(item.description, 2_000),
        },
      );
    });
}

type CheckStep = CheckLog["steps"][number];
type CheckAnnotation = CheckLog["annotations"][number];

/** REST `actions/jobs/{id}` → its steps. */
export function parseJobSteps(job: unknown): CheckStep[] {
  return list(obj(job).steps)
    .map((entry) => obj(entry))
    .map((step) =>
      withOptional<CheckStep>(
        { name: clip(step.name, 500), status: checkRunStatus(step.status, step.conclusion) },
        { startedAt: opt(step.started_at, 64), completedAt: opt(step.completed_at, 64) },
      ),
    )
    .slice(0, 200);
}

/** REST `check-runs/{id}/annotations` → annotations. */
export function parseAnnotations(entries: readonly unknown[]): CheckAnnotation[] {
  const annotations: CheckAnnotation[] = [];
  for (const entry of entries) {
    const item = obj(entry);
    const path = opt(item.path, 4_096);
    if (!path) continue;
    annotations.push(
      withOptional<CheckAnnotation>(
        {
          path,
          line: positive(item.start_line) ?? 1,
          level: clip(item.annotation_level, 40) || "notice",
          message: clip(item.message, 8_000),
        },
        { title: opt(item.title, 500) },
      ),
    );
  }
  return annotations.slice(0, 100);
}

/** The last `tailLines` lines of a log, within the wire limit, cut at line boundaries. */
export function tailLog(
  log: string,
  tailLines: number | undefined,
  alreadyTruncated: boolean,
  max: number = PULL_REQUEST_LIMITS.logChars,
): { log: string; truncated: boolean } {
  let text = log;
  let truncated = alreadyTruncated;
  // A tail read from the middle of the stream starts mid-line; drop that partial line.
  if (alreadyTruncated) {
    const newline = text.indexOf("\n");
    if (newline >= 0) text = text.substring(newline + 1);
  }
  if (tailLines !== undefined) {
    const lines = text.split("\n");
    const trailing = lines.at(-1) === "" ? 1 : 0;
    if (lines.length - trailing > tailLines) {
      text = lines.slice(lines.length - trailing - tailLines).join("\n");
      truncated = true;
    }
  }
  if (text.length > max) {
    const newline = text.indexOf("\n", text.length - max);
    text = newline >= 0 ? text.substring(newline + 1) : "";
    truncated = true;
  }
  return { log: text, truncated };
}

/** A `PullRequestRef` key-free label for errors. */
export const refLabel = (ref: PullRequestRef) => `${ref.repo}#${ref.number}`;
