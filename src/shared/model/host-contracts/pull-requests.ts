import { z } from "zod";
import type { HostRpcMethodDefinition } from "./methods";
import { IdentifierSchema, JsonObjectSchema, SafeCounterSchema } from "./schemas";

/**
 * GitHub pull requests the Host reads, caches, watches and changes for its clients. The Host owns
 * the data; clients read it through these methods and the `pullRequests` subscription target.
 * Wire schemas allow only lengths and safe integers: the Host checks formats (40-hex SHAs,
 * repository names, URLs) before it calls GitHub.
 */
export const PULL_REQUESTS_LINK_CAPABILITY = "pullRequests.link.v1";
export const PULL_REQUESTS_SERVICE_CAPABILITY = "pullRequests.service.v1";
export const PULL_REQUESTS_STREAM_CAPABILITY = "pullRequests.stream.v1";
export const PULL_REQUESTS_WRITE_CAPABILITY = "pullRequests.write.v1";
export const PULL_REQUESTS_GUIDE_CAPABILITY = "pullRequests.guide.v1";

export const PULL_REQUEST_LIMITS = {
  /** Refs of one `pullRequests.snapshot` call. */
  snapshotRefs: 50,
  /** Failing check names a checks summary carries. */
  failingNames: 10,
  /** File changes of one `pullRequests.setFilesViewed` call. */
  filesViewedChanges: 100,
  /** Inline comments of one review. */
  reviewComments: 50,
  /** Refresh changes the stream keeps. */
  refreshChanges: 64,
  /** Wake notices the stream keeps. */
  refreshNotices: 20,
  /** Pull requests named by one wake message author, and summaries one session badge keeps. */
  perMessage: 10,
  /** Characters of a diff patch. The Host cuts longer ones and sets `truncated`, so a result
   * stays below the 1 MiB WebSocket message limit. */
  patchChars: 786_432,
  /** Characters of a check log tail; same reason as `patchChars`. */
  logChars: 524_288,
} as const;

/** Error messages start with `PULL_REQUEST_<REASON>:`, like `DEVICE_STREAM_UNSUPPORTED:`. */
export const PULL_REQUEST_ERROR_REASONS = [
  "UNAUTHENTICATED",
  "MISSING_CLI",
  "FORBIDDEN",
  "NOT_FOUND",
  /** The text names the time GitHub accepts requests again. */
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK",
  /** The head moved past `expectedHeadSha`; read again before merging or reviewing. */
  "HEAD_MOVED",
  "UNSUPPORTED",
  "FAILED",
] as const;
export type PullRequestErrorReason = (typeof PULL_REQUEST_ERROR_REASONS)[number];

export function pullRequestError(reason: PullRequestErrorReason, detail: string): Error {
  return new Error(`PULL_REQUEST_${reason}: ${detail}`);
}

/** The reason of a pull request error message, or null for any other text. */
export function pullRequestErrorReason(message: string): PullRequestErrorReason | null {
  const match = /^PULL_REQUEST_([A-Z_]+):/.exec(message);
  const reason = match?.[1];
  return (PULL_REQUEST_ERROR_REASONS as readonly string[]).includes(reason ?? "")
    ? (reason as PullRequestErrorReason)
    : null;
}

/** Owner confirmations, the same strings `inbox.provider.request` asks for. */
export const PULL_REQUEST_CONFIRM = {
  rerun: "RERUN_CHECKS",
  state: "CHANGE_PR_STATE",
  comment: "SEND_COMMENT",
  reaction: "CHANGE_PR_REACTION",
  reviewers: "CHANGE_PR_REVIEWERS",
  labels: "CHANGE_PR_LABELS",
  review: "SUBMIT_PR_REVIEW",
} as const;

const text = (max: number) => z.string().max(max);
const required = (max: number) => z.string().min(1).max(max);
const Login = required(100);
const Url = required(2_000);
const IsoTime = required(64);
/** A commit SHA as GitHub reports it; empty only when GitHub has none. */
const Sha = text(64);
/** A request's exact head: 40 hex characters, checked by the Host. */
const ExpectedSha = z.string().min(40).max(40);
const Path = required(4_096);
const Body = text(65_536);
const Count = SafeCounterSchema;
const Line = z.number().int().min(1).max(2_147_483_647);

export const PullRequestRefSchema = z.strictObject({
  host: z.literal("github.com"),
  /** `owner/name`. */
  repo: required(200),
  number: z.number().int().min(1).max(999_999_999),
});
export const MergeMethodSchema = z.enum(["merge", "squash", "rebase"]);
const ActorSchema = z.strictObject({
  login: Login,
  avatarUrl: Url.optional(),
  bot: z.boolean().optional(),
});
const LabelSchema = z.strictObject({ name: required(200), color: text(20) });

/** What the provider of one pull request supports; the UI hides what is false. */
export const PullRequestCapabilitiesSchema = z.strictObject({
  comment: z.boolean(),
  review: z.boolean(),
  merge: z.boolean(),
  autoMerge: z.boolean(),
  draft: z.boolean(),
  close: z.boolean(),
  updateBranch: z.boolean(),
  reviewers: z.boolean(),
  labels: z.boolean(),
  reactions: z.boolean(),
  resolveThreads: z.boolean(),
  filesViewed: z.boolean(),
  rerunChecks: z.boolean(),
  checkLogs: z.boolean(),
  approveWorkflows: z.boolean(),
});

export const ChecksSummarySchema = z.strictObject({
  state: z.enum(["none", "pending", "passing", "failing"]),
  total: Count,
  running: Count,
  passed: Count,
  failed: Count,
  awaitingApproval: Count,
  requiredTotal: Count,
  failing: z.array(required(200)).max(PULL_REQUEST_LIMITS.failingNames),
});

const snapshotShape = {
  ref: PullRequestRefSchema,
  url: Url,
  title: text(1_000),
  state: z.enum(["open", "closed", "merged"]),
  isDraft: z.boolean(),
  author: ActorSchema.optional(),
  headBranch: text(500),
  baseBranch: text(500),
  headSha: Sha,
  updatedAt: IsoTime,
  additions: Count,
  deletions: Count,
  changedFiles: Count,
  reviewDecision: z.enum(["approved", "changes-requested", "review-required"]).nullable(),
  mergeability: z.enum(["mergeable", "conflicting", "unknown"]),
  mergeState: z.enum([
    "clean",
    "blocked",
    "behind",
    "dirty",
    "unstable",
    "draft",
    "has-hooks",
    "unknown",
  ]),
  autoMerge: z.strictObject({ method: MergeMethodSchema }).optional(),
  inMergeQueue: z.boolean().optional(),
  checks: ChecksSummarySchema,
  /** Epoch ms of the GitHub read this came from. */
  observedAt: Count,
  /** A cached value returned because the fresh read failed. */
  stale: z.literal(true).optional(),
};
export const PullRequestSnapshotSchema = z.strictObject(snapshotShape);

export const PullRequestCheckStatusSchema = z.enum([
  "pending",
  "running",
  "action-required",
  "success",
  "failure",
  "cancelled",
  "skipped",
  "neutral",
]);
export const PullRequestCheckSchema = z.strictObject({
  id: required(200),
  name: required(500),
  workflow: text(500).optional(),
  required: z.boolean(),
  status: PullRequestCheckStatusSchema,
  url: Url.optional(),
  jobId: Count.optional(),
  runId: Count.optional(),
  startedAt: IsoTime.optional(),
  completedAt: IsoTime.optional(),
  description: text(2_000).optional(),
});

export const PullRequestReviewerSchema = z.strictObject({
  login: Login,
  avatarUrl: Url.optional(),
  kind: z.enum(["user", "team", "bot"]),
  state: z.enum(["requested", "approved", "changes-requested", "commented", "dismissed"]),
});

export const PullRequestDetailSchema = z.strictObject({
  ...snapshotShape,
  body: Body,
  createdAt: IsoTime,
  mergedAt: IsoTime.optional(),
  closedAt: IsoTime.optional(),
  mergedBy: Login.optional(),
  behindBy: Count.optional(),
  labels: z.array(LabelSchema).max(100),
  reviewers: z.array(PullRequestReviewerSchema).max(100),
  checkRuns: z.array(PullRequestCheckSchema).max(1_000),
  mergeMethods: z.array(MergeMethodSchema).max(3),
  autoMergeAllowed: z.boolean(),
  viewer: z.strictObject({
    login: Login,
    canMerge: z.boolean(),
    canUpdate: z.boolean(),
    didAuthor: z.boolean(),
    canUpdateBranch: z.boolean(),
  }),
  mergeQueueRemoval: z
    .strictObject({ id: required(200), at: IsoTime, reason: text(500) })
    .optional(),
  capabilities: PullRequestCapabilitiesSchema,
});

export const ReactionContentSchema = z.enum([
  "THUMBS_UP",
  "THUMBS_DOWN",
  "LAUGH",
  "HOORAY",
  "CONFUSED",
  "HEART",
  "ROCKET",
  "EYES",
]);
const ReviewStateSchema = z.enum([
  "approved",
  "changes-requested",
  "commented",
  "dismissed",
  "pending",
]);
export const PullRequestCommentSchema = z.strictObject({
  id: required(200),
  kind: z.enum(["issue-comment", "review-comment", "review"]),
  author: ActorSchema,
  body: Body,
  createdAt: IsoTime,
  editedAt: IsoTime.optional(),
  url: Url,
  path: Path.optional(),
  line: Line.optional(),
  reviewState: ReviewStateSchema.optional(),
  reactions: z
    .array(
      z.strictObject({ content: ReactionContentSchema, count: Count, viewerReacted: z.boolean() }),
    )
    .max(8)
    .optional(),
  canEdit: z.boolean(),
});
const Cursor = required(500);
export const PullRequestReviewThreadSchema = z.strictObject({
  id: required(200),
  path: Path,
  /** Null for an outdated thread whose line left the diff. */
  line: Line.nullable(),
  side: z.enum(["new", "old"]),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  comments: z.array(PullRequestCommentSchema).max(100),
  /**
   * `comments` are the thread's newest, oldest first; this names the earlier ones, read with
   * `pullRequests.threadComments` (which pages further back the same way).
   */
  nextCursor: Cursor.optional(),
  canResolve: z.boolean(),
});
export const PullRequestActivitySchema = z.strictObject({
  comments: z.array(PullRequestCommentSchema).max(1_000),
  reviewThreads: z.array(PullRequestReviewThreadSchema).max(1_000),
  commits: z
    .array(
      z.strictObject({
        oid: Sha,
        headline: text(1_000),
        committedAt: IsoTime,
        authors: z.array(Login).max(20),
      }),
    )
    .max(250),
  commentCount: Count,
  /** Something was left out to stay within page and size limits. */
  truncated: z.boolean(),
  stale: z.literal(true).optional(),
});

/** Same patch and file shape as the desktop's GitHub diff read. */
export const PullRequestDiffSchema = z.strictObject({
  headSha: Sha,
  baseSha: Sha,
  /** Set when the diff is of one commit instead of the whole pull request. */
  commit: Sha.optional(),
  patch: text(PULL_REQUEST_LIMITS.patchChars),
  files: z
    .array(
      z.strictObject({
        path: Path,
        oldPath: Path.optional(),
        status: required(40),
        additions: Count,
        deletions: Count,
        /** GitHub sent no patch for this file (binary or too large). */
        withheld: z.literal(true).optional(),
      }),
    )
    .max(3_000),
  truncated: z.boolean(),
});

/** GitHub's DISMISSED (viewed, then changed by a push) arrives as `changed`. */
export const FilesViewedSchema = z.strictObject({
  headSha: Sha,
  truncated: z.boolean(),
  files: z
    .array(z.strictObject({ path: Path, state: z.enum(["viewed", "unviewed", "changed"]) }))
    .max(3_000),
  stale: z.literal(true).optional(),
});

export const ReviewVerdictSchema = z.enum(["comment", "approve", "request-changes"]);
export const ReviewDraftCommentSchema = z.strictObject({
  id: required(100),
  path: Path,
  side: z.enum(["new", "old"]),
  line: Line,
  startLine: Line.optional(),
  body: required(65_536),
});
const reviewDraftFields = {
  ref: PullRequestRefSchema,
  /** The head the comments' lines belong to. */
  headSha: Sha,
  body: Body,
  verdict: ReviewVerdictSchema.optional(),
  comments: z.array(ReviewDraftCommentSchema).max(PULL_REQUEST_LIMITS.reviewComments),
};
export const ReviewDraftSchema = z.strictObject({ ...reviewDraftFields, updatedAt: Count });

const Excerpt = z.strictObject({
  path: Path,
  side: z.enum(["new", "old"]),
  start: Line,
  end: Line,
  caption: text(500),
});
export const ReviewGuideStopSchema = z.strictObject({
  title: required(200),
  summary: text(4_000),
  attention: z
    .strictObject({
      kind: z.enum(["tradeoff", "contract", "product", "risk", "accessibility"]),
      note: text(1_000),
    })
    .nullable(),
  excerpts: z.array(Excerpt).max(20),
  files: z.array(z.strictObject({ path: Path, note: text(1_000).optional() })).max(500),
  notes: z
    .array(z.strictObject({ path: Path, line: Line, title: text(200), body: text(4_000) }))
    .max(40),
  questions: z.array(text(1_000)).max(10),
});
const GuideModelSchema = z.strictObject({ harness: required(100), model: required(200) });
export const ReviewGuideSchema = z.strictObject({
  headSha: Sha,
  generatedAt: Count,
  model: GuideModelSchema,
  stops: z.array(ReviewGuideStopSchema).max(10),
});
export const ReviewGuideResultSchema = z.strictObject({
  guide: ReviewGuideSchema.nullable(),
  currentHeadSha: Sha,
  /** The guide was written for an older head. */
  stale: z.boolean(),
  run: z
    .union([
      z.strictObject({ state: z.literal("running"), headSha: Sha, startedAt: Count }),
      z.strictObject({
        state: z.literal("failed"),
        headSha: Sha,
        failedAt: Count,
        detail: text(2_000),
      }),
    ])
    .nullable(),
});
export const ReviewGuideSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  model: GuideModelSchema.optional(),
  instructions: text(4_000).optional(),
});

const FailedCheck = z.strictObject({ name: required(200), url: Url.optional() });
/** One thing a watch reports. Each wake carries the events since the last one. */
export const PullRequestWatchEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("checks-failed"), failed: z.array(FailedCheck).max(10) }),
  /** `required: false`: the advisory checks that were still running settled green too. */
  z.strictObject({ kind: z.literal("checks-passed"), count: Count, required: z.boolean() }),
  z.strictObject({
    kind: z.literal("checks-finished"),
    passed: Count,
    failing: z.array(FailedCheck).max(10),
  }),
  z.strictObject({
    kind: z.literal("checks-awaiting-approval"),
    checks: z.array(required(200)).max(10),
  }),
  z.strictObject({ kind: z.literal("no-checks"), minutes: Count }),
  z.strictObject({ kind: z.literal("conflicting") }),
  z.strictObject({ kind: z.literal("needs-rebase") }),
  z.strictObject({ kind: z.literal("merge-queue-removed"), reason: text(500) }),
  z.strictObject({
    kind: z.literal("remarks"),
    items: z
      .array(
        z.strictObject({
          id: required(200),
          kind: z.enum(["issue-comment", "review-comment", "review"]),
          author: Login,
          /** At most 200 graphemes. */
          snippet: text(1_000),
          url: Url,
          path: Path.optional(),
          reviewState: ReviewStateSchema.optional(),
        }),
      )
      .max(10),
  }),
  z.strictObject({ kind: z.literal("merged") }),
  z.strictObject({ kind: z.literal("closed") }),
  /** Reads kept failing; the watch ends with this event. */
  z.strictObject({ kind: z.literal("unreadable"), detail: text(500) }),
]);

const EndReason = z.enum(["merged", "closed", "stopped", "comment-cap", "unreadable", "archived"]);
export const PullRequestWatchSchema = z.strictObject({
  startedAt: Count,
  startedBy: z.enum(["user", "agent"]),
  /** `checks` holds the session only while checks run; `merged` until the pull request ends. */
  until: z.enum(["checks", "merged"]),
  baseline: z.enum(["all", "checks", "done"]),
  headSha: Sha.nullable(),
  checksPending: z.boolean(),
  checksAwaitedSince: Count.optional(),
  toldFailed: z.array(required(200)).max(1_000),
  toldPassed: z.array(required(200)).max(1_000),
  owedChecks: z.array(required(200)).max(1_000),
  approvalAnnounced: z.boolean(),
  approvalHolds: z.array(required(200)).max(1_000),
  /** ISO time of the newest comment or review already reported. */
  remarksThrough: text(64),
  remarkIds: z.array(required(200)).max(1_000),
  conflictTold: z.boolean(),
  behindTold: z.boolean(),
  mergeQueueRemovalId: required(200).nullable(),
  commentWakes: Count,
  readFailures: Count,
  /** Wakes delivered so far; part of each wake's digest, so a repeated wake gets a new id. */
  wakesDelivered: Count.optional(),
  pending: z
    .strictObject({ events: z.array(PullRequestWatchEventSchema).max(100), digest: required(200) })
    .optional(),
  lastError: text(2_000).optional(),
});

export const SessionPullRequestLinkSchema = z.strictObject({
  id: IdentifierSchema,
  sessionId: IdentifierSchema,
  projectId: IdentifierSchema,
  ref: PullRequestRefSchema,
  url: Url,
  source: z.enum(["user", "agent", "created"]),
  linkedAt: Count,
  snapshot: PullRequestSnapshotSchema.optional(),
  watch: PullRequestWatchSchema.optional(),
  endedWatch: z.strictObject({ reason: EndReason, endedAt: Count }).optional(),
});

/**
 * A refresh notice whose `linkId` starts with this reports a finished review guide run (outcome
 * `completed` or `failed`, no events), not a watch wake.
 */
export const REVIEW_GUIDE_NOTICE_PREFIX = "review-guide:";

/** What one watched pull request did, as one entry of a wake message author. */
export const PullRequestWakeNotificationSchema = z.strictObject({
  version: z.literal(1),
  linkId: IdentifierSchema,
  ref: PullRequestRefSchema,
  url: Url,
  outcome: z.enum(["completed", "failed", "updated"]),
  summary: text(500),
  headSha: Sha.optional(),
  events: z.array(PullRequestWatchEventSchema).max(20),
  /** Set when this wake ended the watch. */
  stopped: EndReason.optional(),
});

/**
 * Carried by the author of a wake message (`reason: "pr-watch"`). It lives only on the transcript
 * block's author, which is open JSON on every wire: the strict `SessionMessageAuthorSchema` that
 * installed clients parse for queue rows never gains `pullRequests`, and a wake is a `send`, so it
 * never becomes a queue row.
 */
export const PrWatchMessageAuthorSchema = z.strictObject({
  kind: z.literal("automation"),
  id: z.string().min(1),
  name: z.string(),
  reason: z.literal("pr-watch"),
  operationId: z.string().min(1).optional(),
  pullRequests: z
    .array(PullRequestWakeNotificationSchema)
    .min(1)
    .max(PULL_REQUEST_LIMITS.perMessage),
});

/**
 * The wake entries of a message author, or undefined for any other author. Malformed entries are
 * dropped, so a wake from a newer or older Host degrades to a plain automation message.
 */
export function readPrWatchWake(author: unknown): PullRequestWakeNotification[] | undefined {
  if (!author || typeof author !== "object") return undefined;
  const { kind, reason, pullRequests } = author as Record<string, unknown>;
  if (kind !== "automation" || reason !== "pr-watch" || !Array.isArray(pullRequests))
    return undefined;
  const entries = pullRequests.slice(0, PULL_REQUEST_LIMITS.perMessage).flatMap((entry) => {
    const parsed = PullRequestWakeNotificationSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return entries.length ? entries : undefined;
}

/** Payload of the `{kind: "pullRequests", projectId}` subscription. */
export const PullRequestRefreshSnapshotSchema = z.strictObject({
  /** Changes when the Host restarts; a new id means every cached read is old. */
  streamId: IdentifierSchema,
  revision: Count,
  changes: z
    .array(
      z.strictObject({
        seq: Count,
        /** `github.com/owner/repo#N`. */
        key: required(300),
        ref: PullRequestRefSchema,
        reason: z.enum(["poll", "mutation", "push", "rerun", "watch", "guide"]),
        parts: z
          .array(
            z.enum([
              "snapshot",
              "detail",
              "checks",
              "activity",
              "diff",
              "filesViewed",
              "draft",
              "guide",
              "links",
            ]),
          )
          .min(1)
          .max(9),
      }),
    )
    .max(PULL_REQUEST_LIMITS.refreshChanges),
  notices: z
    .array(
      z.strictObject({
        seq: Count,
        at: Count,
        sessionId: IdentifierSchema.optional(),
        notification: PullRequestWakeNotificationSchema,
      }),
    )
    .max(PULL_REQUEST_LIMITS.refreshNotices),
});

// RPC params and results. Every method takes the project whose checkout and Host own the read.

const Project = { projectId: IdentifierSchema };
const Target = { ...Project, ref: PullRequestRefSchema };
const Fresh = { fresh: z.boolean().optional() };
const Candidates = <T extends z.ZodType>(item: T) => z.array(item).max(500).optional();

/** Mobile's original trio, unchanged on the wire. `watchId` is the link id. */
export const PullRequestsLinkParamsSchema = z.strictObject({
  ...Project,
  sessionId: IdentifierSchema,
  number: PullRequestRefSchema.shape.number.optional(),
  url: text(500).optional(),
});
export const PullRequestsLinkResultSchema = z.strictObject({
  watchId: IdentifierSchema,
  number: PullRequestRefSchema.shape.number,
  url: Url,
  /** Upper case, as `gh` reports it (`OPEN`, `MERGED`, `CLOSED`). */
  state: text(40),
});
export const PullRequestsUnlinkParamsSchema = z.strictObject({
  ...Project,
  sessionId: IdentifierSchema,
  watchId: IdentifierSchema,
});
export const PullRequestsUnlinkResultSchema = z.strictObject({ removed: z.boolean() });
export const PullRequestsLinkedParamsSchema = z.strictObject({
  ...Project,
  sessionId: IdentifierSchema,
});
export const PullRequestsLinkedResultSchema = z.strictObject({
  watches: z
    .array(
      z.strictObject({
        ...PullRequestsLinkResultSchema.shape,
        /** The watch's last read; opaque to clients. */
        snapshot: JsonObjectSchema.optional(),
        lastError: text(2_000).optional(),
      }),
    )
    .max(1_000),
});

const SnapshotError = z.strictObject({ ref: PullRequestRefSchema, error: text(2_000) });
const CheckStep = z.strictObject({
  name: text(500),
  status: PullRequestCheckStatusSchema,
  startedAt: IsoTime.optional(),
  completedAt: IsoTime.optional(),
});
const CheckAnnotation = z.strictObject({
  path: Path,
  line: Line,
  level: required(40),
  title: text(500).optional(),
  message: text(8_000),
});
const RerunBase = { ...Target, confirm: z.literal(PULL_REQUEST_CONFIRM.rerun) };
export const PullRequestActionSchema = z.enum([
  "merge",
  "enable-auto-merge",
  "disable-auto-merge",
  "ready",
  "draft",
  "close",
  "reopen",
  "update-branch",
  "approve-workflows",
]);
const ReviewerCandidate = z.strictObject({
  login: Login,
  avatarUrl: Url.optional(),
  kind: z.enum(["user", "team", "bot"]),
});
const MetadataValues = z.array(required(200)).min(1).max(100);
const DraftKey = z.strictObject(Target);

export const PULL_REQUESTS_RPC = {
  "pullRequests.snapshot": {
    params: z.strictObject({
      ...Project,
      refs: z.array(PullRequestRefSchema).min(1).max(PULL_REQUEST_LIMITS.snapshotRefs),
      ...Fresh,
    }),
    result: z.strictObject({
      snapshots: z
        .array(z.union([PullRequestSnapshotSchema, SnapshotError]))
        .max(PULL_REQUEST_LIMITS.snapshotRefs),
    }),
  },
  /** The open or latest pull request of a checkout's branch. */
  "pullRequests.forBranch": {
    params: z.strictObject({ ...Project, cwd: required(4_096) }),
    result: z.strictObject({ snapshot: PullRequestSnapshotSchema.nullable() }),
  },
  "pullRequests.detail": {
    params: z.strictObject({ ...Target, ...Fresh }),
    result: PullRequestDetailSchema,
  },
  "pullRequests.activity": {
    params: z.strictObject({ ...Target, ...Fresh }),
    result: PullRequestActivitySchema,
  },
  "pullRequests.threadComments": {
    params: z.strictObject({ ...Target, threadId: required(200), cursor: Cursor }),
    result: z.strictObject({
      comments: z.array(PullRequestCommentSchema).max(100),
      nextCursor: Cursor.optional(),
    }),
  },
  "pullRequests.diff": {
    params: z.strictObject({
      ...Target,
      /** One commit of the pull request instead of all of them. */
      commit: ExpectedSha.optional(),
      fullContext: z.boolean().optional(),
    }),
    result: PullRequestDiffSchema,
  },
  "pullRequests.checkLog": {
    params: z.strictObject({
      ...Target,
      checkId: required(200),
      tailLines: z.number().int().min(1).max(2_000).optional(),
    }),
    result: z.strictObject({
      log: text(PULL_REQUEST_LIMITS.logChars),
      truncated: z.boolean(),
      steps: z.array(CheckStep).max(200),
      annotations: z.array(CheckAnnotation).max(100),
    }),
  },
  /** Reruns the named checks, or every failed one. */
  "pullRequests.checksRerun": {
    params: z.union([
      z.strictObject({ ...RerunBase, checkIds: z.array(required(200)).min(1).max(50) }),
      z.strictObject({ ...RerunBase, failed: z.literal(true) }),
    ]),
    result: z.strictObject({
      rerun: z.array(required(200)).max(100),
      /** Checks that could not be rerun, and why. */
      notes: z.array(text(1_000)).max(100),
    }),
  },
  "pullRequests.filesViewed": {
    params: z.strictObject(Target),
    result: FilesViewedSchema,
  },
  "pullRequests.setFilesViewed": {
    params: z.strictObject({
      ...Target,
      files: z
        .array(z.strictObject({ path: Path, viewed: z.boolean() }))
        .min(1)
        .max(PULL_REQUEST_LIMITS.filesViewedChanges),
    }),
    result: FilesViewedSchema,
  },
  "pullRequests.action": {
    params: z.strictObject({
      ...Target,
      action: PullRequestActionSchema,
      /** For `merge` and `enable-auto-merge`; the repository default otherwise. */
      method: MergeMethodSchema.optional(),
      expectedHeadSha: ExpectedSha,
      confirm: z.literal(PULL_REQUEST_CONFIRM.state),
    }),
    result: PullRequestDetailSchema,
  },
  /** A new conversation comment, or a reply in a review thread. */
  "pullRequests.comment": {
    params: z.strictObject({
      ...Target,
      body: required(65_536),
      threadId: required(200).optional(),
      confirm: z.literal(PULL_REQUEST_CONFIRM.comment),
    }),
    result: z.strictObject({ comment: PullRequestCommentSchema }),
  },
  "pullRequests.resolveThread": {
    params: z.strictObject({
      ...Target,
      threadId: required(200),
      resolved: z.boolean(),
      confirm: z.literal(PULL_REQUEST_CONFIRM.comment),
    }),
    result: z.strictObject({ threadId: required(200), isResolved: z.boolean() }),
  },
  "pullRequests.reaction": {
    params: z.strictObject({
      ...Target,
      /** GitHub node id of the comment, review or pull request. */
      subjectId: required(200),
      content: ReactionContentSchema,
      op: z.enum(["add", "remove"]),
      confirm: z.literal(PULL_REQUEST_CONFIRM.reaction),
    }),
    result: z.strictObject({
      subjectId: required(200),
      content: ReactionContentSchema,
      reacted: z.boolean(),
    }),
  },
  /** `candidates` reads who can be requested; `add`/`remove` change the request. */
  "pullRequests.reviewers": {
    params: z.discriminatedUnion("op", [
      z.strictObject({ ...Target, op: z.literal("candidates"), query: text(100).optional() }),
      z.strictObject({
        ...Target,
        op: z.enum(["add", "remove"]),
        values: MetadataValues,
        confirm: z.literal(PULL_REQUEST_CONFIRM.reviewers),
      }),
    ]),
    result: z.strictObject({
      reviewers: z.array(PullRequestReviewerSchema).max(100),
      candidates: Candidates(ReviewerCandidate),
    }),
  },
  "pullRequests.labels": {
    params: z.discriminatedUnion("op", [
      z.strictObject({ ...Target, op: z.literal("candidates"), query: text(100).optional() }),
      z.strictObject({
        ...Target,
        op: z.enum(["add", "remove"]),
        values: MetadataValues,
        confirm: z.literal(PULL_REQUEST_CONFIRM.labels),
      }),
    ]),
    result: z.strictObject({
      labels: z.array(LabelSchema).max(100),
      candidates: Candidates(LabelSchema),
    }),
  },
  "pullRequests.review.draft.get": {
    params: DraftKey,
    result: z.strictObject({ draft: ReviewDraftSchema.nullable() }),
  },
  "pullRequests.review.draft.set": {
    params: z.strictObject({ ...Project, ...reviewDraftFields }),
    result: z.strictObject({ draft: ReviewDraftSchema }),
  },
  "pullRequests.review.draft.discard": {
    params: DraftKey,
    result: z.strictObject({ discarded: z.boolean() }),
  },
  /** Posts a review on `expectedHeadSha` and discards the stored draft. */
  "pullRequests.review.submit": {
    params: z.strictObject({
      ...Target,
      expectedHeadSha: ExpectedSha,
      verdict: ReviewVerdictSchema,
      body: Body,
      comments: z
        .array(ReviewDraftCommentSchema)
        .max(PULL_REQUEST_LIMITS.reviewComments)
        .optional(),
      confirm: z.literal(PULL_REQUEST_CONFIRM.review),
    }),
    result: z.strictObject({ reviewId: required(200), url: Url.optional() }),
  },
  /** One session's links, or every link of the project. */
  "pullRequests.links": {
    params: z.strictObject({ ...Project, sessionId: IdentifierSchema.optional() }),
    result: z.strictObject({ links: z.array(SessionPullRequestLinkSchema).max(1_000) }),
  },
  "pullRequests.linkSet": {
    params: z.strictObject({ ...Target, sessionId: IdentifierSchema }),
    result: z.strictObject({ link: SessionPullRequestLinkSchema }),
  },
  "pullRequests.linkRemove": {
    params: z.strictObject({ ...Target, sessionId: IdentifierSchema }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  "pullRequests.watchSet": {
    params: z.strictObject({
      ...Project,
      linkId: IdentifierSchema,
      watching: z.boolean(),
      until: PullRequestWatchSchema.shape.until.optional(),
    }),
    result: z.strictObject({ link: SessionPullRequestLinkSchema }),
  },
  "pullRequests.guide.get": {
    params: z.strictObject(Target),
    result: ReviewGuideResultSchema,
  },
  /** Starts a guide for the current head, or joins the run already writing it. */
  "pullRequests.guide.write": {
    params: z.strictObject({ ...Target, expectedHeadSha: ExpectedSha.optional() }),
    result: ReviewGuideResultSchema,
  },
  "pullRequests.guide.settings.get": {
    params: z.strictObject(Project),
    result: z.strictObject({
      global: ReviewGuideSettingsSchema,
      /** This project's own settings; null when it follows the global ones. */
      project: ReviewGuideSettingsSchema.nullable(),
    }),
  },
  "pullRequests.guide.settings.set": {
    params: z.strictObject({
      ...Project,
      scope: z.enum(["global", "project"]),
      /** Null removes the project's own settings. */
      settings: ReviewGuideSettingsSchema.nullable(),
    }),
    result: z.strictObject({
      global: ReviewGuideSettingsSchema,
      project: ReviewGuideSettingsSchema.nullable(),
    }),
  },
  "pullRequests.quota": {
    params: z.strictObject(Project),
    result: z.strictObject({
      resources: z
        .array(
          z.strictObject({
            resource: required(100),
            remaining: Count,
            limit: Count,
            /** Epoch ms. */
            resetAt: Count,
          }),
        )
        .max(50),
      /** Epoch ms until which the Host sends GitHub no background reads. */
      pausedUntil: Count.optional(),
    }),
  },
} as const;
export type PullRequestsMethod = keyof typeof PULL_REQUESTS_RPC;

type MethodPolicy = { capability: string; query: boolean; responseTimeoutMs: number };
const READ_MS = 45_000;
const SLOW_READ_MS = 75_000;
const WRITE_MS = 60_000;
const LOCAL_MS = 20_000;
const serviceRead = (ms = READ_MS): MethodPolicy => ({
  capability: PULL_REQUESTS_SERVICE_CAPABILITY,
  query: true,
  responseTimeoutMs: ms,
});
/** Changes only Host state: links, watches and drafts. */
const localWrite: MethodPolicy = {
  capability: PULL_REQUESTS_SERVICE_CAPABILITY,
  query: false,
  responseTimeoutMs: LOCAL_MS,
};
/** Changes GitHub. */
const githubWrite: MethodPolicy = {
  capability: PULL_REQUESTS_WRITE_CAPABILITY,
  query: false,
  responseTimeoutMs: WRITE_MS,
};
const guide = (query: boolean): MethodPolicy => ({
  capability: PULL_REQUESTS_GUIDE_CAPABILITY,
  query,
  responseTimeoutMs: query ? LOCAL_MS : READ_MS,
});

export const PULL_REQUESTS_METHOD_POLICY: Record<PullRequestsMethod, MethodPolicy> = {
  "pullRequests.snapshot": serviceRead(),
  "pullRequests.forBranch": serviceRead(),
  "pullRequests.detail": serviceRead(),
  "pullRequests.activity": serviceRead(),
  "pullRequests.threadComments": serviceRead(),
  "pullRequests.diff": serviceRead(SLOW_READ_MS),
  "pullRequests.checkLog": serviceRead(SLOW_READ_MS),
  "pullRequests.filesViewed": serviceRead(),
  "pullRequests.review.draft.get": serviceRead(LOCAL_MS),
  "pullRequests.links": serviceRead(LOCAL_MS),
  "pullRequests.quota": serviceRead(LOCAL_MS),
  "pullRequests.review.draft.set": localWrite,
  "pullRequests.review.draft.discard": localWrite,
  "pullRequests.linkSet": localWrite,
  "pullRequests.linkRemove": localWrite,
  "pullRequests.watchSet": localWrite,
  "pullRequests.checksRerun": githubWrite,
  "pullRequests.setFilesViewed": githubWrite,
  "pullRequests.action": githubWrite,
  "pullRequests.comment": githubWrite,
  "pullRequests.resolveThread": githubWrite,
  "pullRequests.reaction": githubWrite,
  "pullRequests.reviewers": githubWrite,
  "pullRequests.labels": githubWrite,
  "pullRequests.review.submit": githubWrite,
  "pullRequests.guide.get": guide(true),
  "pullRequests.guide.settings.get": guide(true),
  "pullRequests.guide.write": guide(false),
  "pullRequests.guide.settings.set": guide(false),
};

/** The caller passes its workflow builder in, as `sideThreadsMethods` does. */
export function pullRequestsMethods(
  workflow: (
    requiredCapability: string,
    params: z.ZodType,
    result: z.ZodType,
    query?: boolean,
  ) => HostRpcMethodDefinition,
) {
  return Object.fromEntries(
    Object.entries(PULL_REQUESTS_RPC).map(([method, schema]) => {
      const policy = PULL_REQUESTS_METHOD_POLICY[method as PullRequestsMethod];
      const definition: HostRpcMethodDefinition = {
        ...workflow(policy.capability, schema.params, schema.result, policy.query),
        responseTimeoutMs: policy.responseTimeoutMs,
      };
      return [method, definition];
    }),
  ) as Record<PullRequestsMethod, HostRpcMethodDefinition>;
}

export type PullRequestsParams<M extends PullRequestsMethod> = z.output<
  (typeof PULL_REQUESTS_RPC)[M]["params"]
>;
export type PullRequestsResult<M extends PullRequestsMethod> = z.output<
  (typeof PULL_REQUESTS_RPC)[M]["result"]
>;

export type PullRequestRef = z.output<typeof PullRequestRefSchema>;
export type MergeMethod = z.output<typeof MergeMethodSchema>;
export type PullRequestCapabilities = z.output<typeof PullRequestCapabilitiesSchema>;
export type ChecksSummary = z.output<typeof ChecksSummarySchema>;
export type PullRequestSnapshot = z.output<typeof PullRequestSnapshotSchema>;
export type PullRequestCheckStatus = z.output<typeof PullRequestCheckStatusSchema>;
export type PullRequestCheck = z.output<typeof PullRequestCheckSchema>;
export type PullRequestReviewer = z.output<typeof PullRequestReviewerSchema>;
export type PullRequestDetail = z.output<typeof PullRequestDetailSchema>;
export type ReactionContent = z.output<typeof ReactionContentSchema>;
export type PrComment = z.output<typeof PullRequestCommentSchema>;
export type PrReviewThread = z.output<typeof PullRequestReviewThreadSchema>;
export type PullRequestActivity = z.output<typeof PullRequestActivitySchema>;
export type PullRequestDiff = z.output<typeof PullRequestDiffSchema>;
export type FilesViewed = z.output<typeof FilesViewedSchema>;
export type ReviewVerdict = z.output<typeof ReviewVerdictSchema>;
export type ReviewDraftComment = z.output<typeof ReviewDraftCommentSchema>;
export type ReviewDraft = z.output<typeof ReviewDraftSchema>;
export type ReviewGuideStop = z.output<typeof ReviewGuideStopSchema>;
export type ReviewGuide = z.output<typeof ReviewGuideSchema>;
export type ReviewGuideResult = z.output<typeof ReviewGuideResultSchema>;
export type ReviewGuideSettings = z.output<typeof ReviewGuideSettingsSchema>;
export type WatchEvent = z.output<typeof PullRequestWatchEventSchema>;
export type PullRequestWatch = z.output<typeof PullRequestWatchSchema>;
export type SessionPullRequestLink = z.output<typeof SessionPullRequestLinkSchema>;
export type PullRequestWatchEndReason = z.output<typeof EndReason>;
export type PullRequestWakeNotification = z.output<typeof PullRequestWakeNotificationSchema>;
export type PrWatchMessageAuthor = z.output<typeof PrWatchMessageAuthorSchema>;
export type PullRequestRefreshSnapshot = z.output<typeof PullRequestRefreshSnapshotSchema>;
export type PullRequestAction = z.output<typeof PullRequestActionSchema>;
