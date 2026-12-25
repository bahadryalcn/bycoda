/**
 * GraphQL documents of the GitHub client. Field names were checked against GitHub's public
 * schema (`isRequired(pullRequestNumber:)`, `mergeQueueEntry`, `checkRunCountsByState`,
 * `statusContextCountsByState`, `filteredCount`, `viewerViewedState`, mutation inputs).
 * Aliased batches build one selection per pull request, each with its own number variable,
 * because `isRequired` takes the pull request number as an argument.
 */

/** Context page size and pages read per commit (10 × 100 contexts). */
export const CONTEXT_PAGE = 100;
export const CONTEXT_PAGES = 10;
/** Pull requests per aliased fingerprint or snapshot request. */
export const BATCH_SIZE = 25;
export const ACTIVITY_PAGES = 10;
export const THREAD_COMMENTS_PAGE = 50;
export const FILE_PAGES = 30;

const checkContextFields = (numberVar: string) => `
  __typename
  ... on CheckRun {
    databaseId
    name
    status
    conclusion
    startedAt
    completedAt
    detailsUrl
    isRequired(pullRequestNumber: ${numberVar})
    checkSuite { workflowRun { databaseId workflow { name } } }
  }
  ... on StatusContext {
    context
    state
    targetUrl
    description
    createdAt
    isRequired(pullRequestNumber: ${numberVar})
  }`;

const contextsPage = (numberVar: string, after = "") => `
  commits(last: 1) {
    nodes {
      commit {
        statusCheckRollup {
          contexts(first: ${CONTEXT_PAGE}${after}) {
            pageInfo { hasNextPage endCursor }
            nodes { ${checkContextFields(numberVar)} }
          }
        }
      }
    }
  }`;

/** Snapshot fields that do not need the pull request number as a GraphQL argument. */
const snapshotBaseFields = `
  id
  number
  title
  url
  state
  isDraft
  mergeable
  mergeStateStatus
  reviewDecision
  additions
  deletions
  changedFiles
  updatedAt
  headRefName
  baseRefName
  headRefOid
  author { __typename login avatarUrl }
  autoMergeRequest { mergeMethod }
  mergeQueueEntry { id }`;

/** What a snapshot shows: one pull request's state, merge standing and checks. */
const snapshotFields = (numberVar: string) => `
  ${snapshotBaseFields}
  ${contextsPage(numberVar)}`;

const actor = "{ __typename login avatarUrl }";
const reactionGroups = "reactionGroups { content viewerHasReacted reactors { totalCount } }";

/** The detail of one pull request with the viewer's standing; `$headRef` is `refs/pull/N/head`. */
export const PULL_REQUEST_CORE = `
query PullRequestCore($owner: String!, $name: String!, $number: Int!, $headRef: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    mergeCommitAllowed
    squashMergeAllowed
    rebaseMergeAllowed
    viewerDefaultMergeMethod
    autoMergeAllowed
    viewerPermission
    pullRequest(number: $number) {
      ${snapshotFields("$number")}
      body
      createdAt
      mergedAt
      closedAt
      mergedBy { login }
      baseRefOid
      isCrossRepository
      viewerCanUpdate
      viewerDidAuthor
      viewerCanUpdateBranch
      baseRef { compare(headRef: $headRef) { behindBy } }
      reviewRequests(first: 100) {
        nodes {
          requestedReviewer {
            __typename
            ... on User { login avatarUrl }
            ... on Bot { login avatarUrl }
            ... on Mannequin { login avatarUrl }
            ... on Team { combinedSlug teamAvatarUrl: avatarUrl }
          }
        }
      }
      latestReviews(first: 100) { nodes { state author ${actor} } }
      labels(first: 100) { nodes { name color } }
      mergeQueueRemovals: timelineItems(last: 1, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
        nodes { ... on RemovedFromMergeQueueEvent { id createdAt reason } }
      }
    }
  }
}`;

/** The next page of the head commit's check contexts. */
export const CHECK_CONTEXTS = `
query PullRequestCheckContexts($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      ${contextsPage("$number", ", after: $after")}
    }
  }
}`;

/** Snapshots of several pull requests in one request; alias `p<i>` per pull request. */
export function snapshotBatchQuery(count: number): string {
  const vars = Array.from(
    { length: count },
    (_, i) => `$o${i}: String!, $r${i}: String!, $n${i}: Int!`,
  );
  const parts = Array.from(
    { length: count },
    (_, i) =>
      `p${i}: repository(owner: $o${i}, name: $r${i}) { pullRequest(number: $n${i}) { ${snapshotFields(`$n${i}`)} } }`,
  );
  return `query PullRequestSnapshots(${vars.join(", ")}) {\n${parts.join("\n")}\n}`;
}

const fingerprintFields = `
  state
  isDraft
  mergeable
  mergeStateStatus
  reviewDecision
  headRefOid
  isInMergeQueue
  autoMergeRequest { mergeMethod }
  comments(first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes { updatedAt } }
  reviews(last: 1) { totalCount nodes { updatedAt } }
  reviewThreads { totalCount }
  mergeQueueRemovals: timelineItems(itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { filteredCount }
  commits(last: 1) {
    nodes {
      commit {
        statusCheckRollup {
          contexts {
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
          }
        }
      }
    }
  }`;

/** What the poll compares, for up to 25 pull requests in one request; alias `p<i>`. */
export function fingerprintBatchQuery(count: number): string {
  const vars = Array.from(
    { length: count },
    (_, i) => `$o${i}: String!, $r${i}: String!, $n${i}: Int!`,
  );
  const parts = Array.from(
    { length: count },
    (_, i) =>
      `p${i}: repository(owner: $o${i}, name: $r${i}) { pullRequest(number: $n${i}) { ${fingerprintFields} } }`,
  );
  return `query PullRequestFingerprints(${vars.join(", ")}) {\n${parts.join("\n")}\n}`;
}

/** Variables of an aliased batch, in the order of `refs`. */
export function batchVariables(
  refs: readonly { owner: string; name: string; number: number }[],
): Record<string, unknown> {
  const variables: Record<string, unknown> = {};
  refs.forEach((ref, i) => {
    variables[`o${i}`] = ref.owner;
    variables[`r${i}`] = ref.name;
    variables[`n${i}`] = ref.number;
  });
  return variables;
}

const issueCommentFields = `
  id
  body
  createdAt
  lastEditedAt
  url
  viewerCanUpdate
  author ${actor}
  ${reactionGroups}`;

const reviewCommentFields = `
  id
  body
  createdAt
  lastEditedAt
  url
  path
  line
  viewerCanUpdate
  author ${actor}
  ${reactionGroups}`;

/**
 * The conversation: newest issue comments, reviews and review threads (paged backwards), newest
 * commits, and each thread's newest comments, so a new reply in a long thread is always read.
 * `reviewThreads` takes no `orderBy`; paging backwards keeps the newest threads when the page
 * budget runs out. Each connection is switched on only while it has more to give.
 */
export const PULL_REQUEST_ACTIVITY = `
query PullRequestActivity(
  $owner: String!
  $name: String!
  $number: Int!
  $head: Boolean!
  $withComments: Boolean!
  $commentsBefore: String
  $withReviews: Boolean!
  $reviewsBefore: String
  $withThreads: Boolean!
  $threadsBefore: String
) {
  viewer @include(if: $head) { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 100) @include(if: $head) {
        totalCount
        nodes { commit { oid messageHeadline committedDate authors(first: 10) { nodes { name user { login } } } } }
      }
      comments(last: 100, before: $commentsBefore) @include(if: $withComments) {
        totalCount
        pageInfo { hasPreviousPage startCursor }
        nodes { ${issueCommentFields} }
      }
      reviews(last: 100, before: $reviewsBefore) @include(if: $withReviews) {
        totalCount
        pageInfo { hasPreviousPage startCursor }
        nodes { id body state submittedAt createdAt lastEditedAt url viewerCanUpdate author ${actor} ${reactionGroups} }
      }
      reviewThreads(last: 50, before: $threadsBefore) @include(if: $withThreads) {
        totalCount
        pageInfo { hasPreviousPage startCursor }
        nodes {
          id
          path
          line
          diffSide
          isResolved
          isOutdated
          viewerCanResolve
          viewerCanUnresolve
          comments(last: ${THREAD_COMMENTS_PAGE}) {
            totalCount
            pageInfo { hasPreviousPage startCursor }
            nodes { ${reviewCommentFields} }
          }
        }
      }
    }
  }
}`;

/**
 * Earlier comments of one review thread (the activity read holds its newest), oldest first,
 * with the pull request it belongs to.
 */
export const THREAD_COMMENTS = `
query PullRequestThreadComments($threadId: ID!, $before: String!) {
  node(id: $threadId) {
    ... on PullRequestReviewThread {
      pullRequest { number repository { nameWithOwner } }
      comments(last: 100, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${reviewCommentFields} }
      }
    }
  }
}`;

export const FILES_VIEWED = `
query PullRequestFilesViewed($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`;

/** Pull requests whose head branch has this name, newest first. Includes base snapshot fields
 * and a 1-context probe so check-free PRs finish in one round-trip without a snapshot follow-up. */
export const BRANCH_PULL_REQUEST = `
query BranchPullRequest($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        ${snapshotBaseFields}
        headRepositoryOwner { login }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 1) {
                  pageInfo { hasNextPage endCursor }
                  nodes { __typename }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

/** A page of a pull request search (`$q` names the repository and `is:pr`). */
export const SEARCH_PULL_REQUESTS = `
query SearchPullRequests($q: String!, $first: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url state isDraft updatedAt headRefName baseRefName reviewDecision
        author { login }
        repository { nameWithOwner }
      }
    }
  }
}`;

/** Node id and current head, read before a head-bound or node-addressed write. */
export const PULL_REQUEST_HEAD = `
query PullRequestHead($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    viewerDefaultMergeMethod
    pullRequest(number: $number) { id headRefOid state }
  }
}`;

/** Marks and unmarks files in one request; mutations of one document run in order. */
export function filesViewedMutation(changes: readonly { viewed: boolean }[]): string {
  const vars = changes.map((_, i) => `$f${i}: String!`);
  const parts = changes.map(
    (change, i) =>
      `m${i}: ${change.viewed ? "markFileAsViewed" : "unmarkFileAsViewed"}(input: { pullRequestId: $pullRequestId, path: $f${i} }) { clientMutationId }`,
  );
  return `mutation SetFilesViewed($pullRequestId: ID!, ${vars.join(", ")}) {\n${parts.join("\n")}\n}`;
}

/**
 * Where a client-given subject hangs, so a write named for one pull request cannot reach
 * another. The `pullRequest` fields are aliased apart because their nullability differs.
 */
export const PULL_REQUEST_SUBJECT = `
query PullRequestSubject($owner: String!, $name: String!, $number: Int!, $subjectId: ID!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } }
  node(id: $subjectId) {
    __typename
    id
    ... on IssueComment { issueCommentPullRequest: pullRequest { id } }
    ... on PullRequestReviewComment { reviewCommentPullRequest: pullRequest { id } }
    ... on PullRequestReview { reviewPullRequest: pullRequest { id } }
    ... on PullRequestReviewThread { threadPullRequest: pullRequest { id } }
  }
}`;

export const REVIEWER_CANDIDATES = `
query ReviewerCandidates($owner: String!, $name: String!, $number: Int!, $query: String) {
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 100, query: $query) { nodes { login avatarUrl } }
    pullRequest(number: $number) { author { login } }
  }
}`;

export const LABEL_CANDIDATES = `
query LabelCandidates($owner: String!, $name: String!, $query: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, query: $query, orderBy: { field: NAME, direction: ASC }) { nodes { name color } }
  }
}`;

export const ADD_COMMENT = `
mutation AddComment($subjectId: ID!, $body: String!) {
  addComment(input: { subjectId: $subjectId, body: $body }) {
    commentEdge { node { ${issueCommentFields} } }
  }
}`;

export const ADD_THREAD_REPLY = `
mutation AddThreadReply($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { ${reviewCommentFields} }
  }
}`;

export const RESOLVE_THREAD = `
mutation ResolveThread($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;

export const UNRESOLVE_THREAD = `
mutation UnresolveThread($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;

export const ADD_REACTION = `
mutation AddReaction($subjectId: ID!, $content: ReactionContent!) {
  addReaction(input: { subjectId: $subjectId, content: $content }) { clientMutationId }
}`;

export const REMOVE_REACTION = `
mutation RemoveReaction($subjectId: ID!, $content: ReactionContent!) {
  removeReaction(input: { subjectId: $subjectId, content: $content }) { clientMutationId }
}`;

export const MERGE_PULL_REQUEST = `
mutation MergePullRequest($pullRequestId: ID!, $expectedHeadOid: GitObjectID!, $mergeMethod: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid, mergeMethod: $mergeMethod }) {
    clientMutationId
  }
}`;

export const ENABLE_AUTO_MERGE = `
mutation EnableAutoMerge($pullRequestId: ID!, $expectedHeadOid: GitObjectID!, $mergeMethod: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid, mergeMethod: $mergeMethod }) {
    clientMutationId
  }
}`;

export const DISABLE_AUTO_MERGE = `
mutation DisableAutoMerge($pullRequestId: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) { clientMutationId }
}`;

export const MARK_READY = `
mutation MarkReady($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) { clientMutationId }
}`;

export const CONVERT_TO_DRAFT = `
mutation ConvertToDraft($pullRequestId: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) { clientMutationId }
}`;

export const CLOSE_PULL_REQUEST = `
mutation ClosePullRequest($pullRequestId: ID!) {
  closePullRequest(input: { pullRequestId: $pullRequestId }) { clientMutationId }
}`;

export const REOPEN_PULL_REQUEST = `
mutation ReopenPullRequest($pullRequestId: ID!) {
  reopenPullRequest(input: { pullRequestId: $pullRequestId }) { clientMutationId }
}`;

export const UPDATE_BRANCH = `
mutation UpdateBranch($pullRequestId: ID!, $expectedHeadOid: GitObjectID!) {
  updatePullRequestBranch(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid }) {
    clientMutationId
  }
}`;
