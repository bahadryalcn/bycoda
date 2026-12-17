import type { z } from "zod";
import { sessionWorkCwd } from "../../src/features/sessions/model/session";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { isoTimestamp, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  PULL_REQUEST_LIMITS,
  PullRequestSnapshotSchema,
  pullRequestError,
  pullRequestErrorReason,
  type FilesViewed,
  type MergeMethod,
  type PrComment,
  type PullRequestAction,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestDiff,
  type PullRequestRef,
  type PullRequestSnapshot,
  type PullRequestWakeNotification,
  type PullRequestWatch,
  type PullRequestsLinkedResultSchema,
  type PullRequestsLinkResultSchema,
  type PullRequestsParams,
  type PullRequestsResult,
  type ReactionContent,
  type ReviewDraft,
  type ReviewDraftComment,
  type ReviewVerdict,
  type SessionPullRequestLink,
} from "../../src/shared/model/host-contracts/pull-requests";
import { failureFields } from "../diagnostics/failure-fields";
import { createLogger } from "../diagnostics/logger";
import { measure } from "../diagnostics/perf-metrics";
import { capPatch } from "./github/github-parse";
import type {
  CheckLog,
  CreatePullRequestInput,
  ListPullRequestsInput,
  ProviderCallOptions,
  PullRequestListItem,
  PullRequestProvider,
  RefError,
} from "./provider";
import type { PullRequestGit } from "./pull-request-git";
import {
  PullRequestLinks,
  type ArchiveLinkPort,
  type PullRequestLinkSource,
} from "./pull-request-links";
import {
  isPullRequestRef,
  parsePullRequestUrl,
  pullRequestKey,
  samePullRequest,
} from "./pull-request-ref";
import type { PullRequestStorage, StoredPullRequestLink } from "./pull-request-storage";
import {
  PullRequestSweep,
  SWEEP_TICK_MS,
  type SweepRead,
  type SweepReadMode,
} from "./pull-request-sweep";
import {
  FINISHED_LOG_TTL_MS,
  PullRequestReadCache,
  withStale,
  type CachePart,
  type CacheRead,
} from "./read-cache";
import { PullRequestRefreshRings, type RefreshPart, type RefreshReason } from "./refresh-ring";
import { ReviewDrafts } from "./review-drafts";
import type { ReviewGuideJobs } from "./review-guide/guide-job";
import { NO_CHECKS_MINUTES } from "./watch-evaluate";

const log = createLogger("host.pull-requests");

const HEAD_SHA = /^[0-9a-f]{40}$/i;
/** Writes GitHub accepts only on the head the owner looked at. */
const HEAD_BOUND_ACTIONS: ReadonlySet<PullRequestAction> = new Set(["merge", "update-branch"]);
/** A merge or close the owner or an agent made itself; the watch engine stays silent on it. */
const OWN_END_MS = 10 * 60_000;
/** A branch's pull request is looked up at most this often per checkout. */
const BRANCH_READ_MS = 30_000;
const ERROR_CHARS = 2_000;
/** Known states remembered so repeated reads cost no archive query; cleared past this size. */
const KNOWN_STATES_LIMIT = 5_000;
const INTERACTIVE: ProviderCallOptions = { mode: "interactive" };
const SNAPSHOT_KEYS = Object.keys(PullRequestSnapshotSchema.shape).filter(
  (key) => key !== "stale",
) as (keyof PullRequestSnapshot)[];

type State = PullRequestSnapshot["state"];
type Mode = "interactive" | "background";
type HostSessionView = { projectId: string; session: Parameters<typeof sessionWorkCwd>[0] };
type LegacyLinked = z.output<typeof PullRequestsLinkedResultSchema>;
type LegacyWatchView = LegacyLinked["watches"][number];

export type PullRequestServiceOptions = {
  provider: PullRequestProvider;
  storage: PullRequestStorage;
  archive: ArchiveLinkPort;
  projects: {
    project(id: string): Promise<{ cwd: string }>;
    /** The checkout itself, or one of its worktrees; refuses any other folder. */
    resolveWorktree(projectCwd: string, requested: unknown): Promise<string>;
  };
  sessions: {
    session(id: string): Promise<HostSessionView>;
    /** Narrow committed project membership check, avoiding full session loads. */
    membership?(id: string): Promise<{ projectId: string } | undefined>;
  };
  git?: PullRequestGit;
  /** Wall clock for persisted times. */
  now?: () => number;
  /** Monotonic clock for leases and cadences. */
  clock?: () => number;
  streamId?: string;
  tickMs?: number;
};

/** The snapshot fields of a detail read. */
export function snapshotOf(detail: PullRequestDetail): PullRequestSnapshot {
  const snapshot: Record<string, unknown> = {};
  for (const key of SNAPSHOT_KEYS) if (detail[key] !== undefined) snapshot[key] = detail[key];
  return snapshot as PullRequestSnapshot;
}

/**
 * Whether a new watch waits for checks. A head with no checks yet that an agent just pushed
 * (or that changed within the no-checks window) waits too: its checks may start and even
 * finish before the watch's first read, which must then report them.
 */
function awaitsChecks(input: {
  startedAt: number;
  startedBy: PullRequestWatch["startedBy"];
  snapshot?: PullRequestSnapshot;
}): boolean {
  const checks = input.snapshot?.checks.state;
  if (checks === "pending") return true;
  if (checks !== "none") return false;
  const updated = Date.parse(input.snapshot!.updatedAt);
  return (
    input.startedBy === "agent" ||
    (Number.isFinite(updated) && input.startedAt - updated < NO_CHECKS_MINUTES * 60_000)
  );
}

/** A new watch. The watch engine records its baseline on the first read. */
export function createWatch(input: {
  startedAt: number;
  startedBy: PullRequestWatch["startedBy"];
  until: PullRequestWatch["until"];
  snapshot?: PullRequestSnapshot;
}): PullRequestWatch {
  const pending = awaitsChecks(input);
  return {
    startedAt: input.startedAt,
    startedBy: input.startedBy,
    until: input.until,
    baseline: "all",
    headSha: null,
    checksPending: pending,
    // Waiting on a head without checks starts the no-checks clock, so a repository without
    // CI stops holding the session after `NO_CHECKS_MINUTES`.
    ...(pending && input.snapshot?.checks.state === "none"
      ? { checksAwaitedSince: input.startedAt }
      : {}),
    toldFailed: [],
    toldPassed: [],
    owedChecks: [],
    approvalAnnounced: false,
    approvalHolds: [],
    remarksThrough: isoTimestamp(input.startedAt) ?? "",
    remarkIds: [],
    conflictTold: false,
    behindTold: false,
    mergeQueueRemovalId: null,
    commentWakes: 0,
    readFailures: 0,
  };
}

function checkedRef(ref: PullRequestRef): PullRequestRef {
  if (!isPullRequestRef(ref))
    throw pullRequestError("UNSUPPORTED", "Only github.com pull requests are supported.");
  return ref;
}

/** A Bycoda-made end per pull request: the owner's (no session) or one session's. */
const ownEndKey = (ref: PullRequestRef, sessionId?: string) =>
  `${pullRequestKey(ref)} ${sessionId ?? "*"}`;

function errorText(error: unknown): string {
  return truncateGraphemes(error instanceof Error ? error.message : String(error), ERROR_CHARS);
}

function expectedSha(value: string): string {
  if (!HEAD_SHA.test(value))
    throw pullRequestError("FAILED", "expectedHeadSha must be the 40-character head commit.");
  return value.toLowerCase();
}

const finishedStatus = (check: PullRequestCheck) =>
  check.status !== "pending" && check.status !== "running" && check.status !== "action-required";

/**
 * The Host's pull request facade: every read and write clients and agents make, through one
 * cache and one GitHub client, plus the one poll (`PullRequestSweep`) and the refresh stream.
 * The watch engine plugs in through `onSwept`, `onSweepFailed`, `onReopen` and `notice`.
 */
export class PullRequestService {
  readonly cache: PullRequestReadCache;
  readonly links: PullRequestLinks;
  readonly drafts: ReviewDrafts;
  readonly rings: PullRequestRefreshRings;
  readonly sweep: PullRequestSweep;
  /** Review guide runs; set by the Host wiring, absent where guides cannot run. */
  reviewGuides?: ReviewGuideJobs;
  /** A watched pull request was read by the poll. */
  onSwept?: (
    ref: PullRequestRef,
    detail: PullRequestDetail,
    activity: PullRequestActivity,
  ) => void | Promise<void>;
  /** The poll could not read a watched pull request. */
  onSweepFailed?: (ref: PullRequestRef, error: string) => void | Promise<void>;
  /** Checks run again (rerun or approved workflows): watches wait for them anew. */
  onReopen?: (ref: PullRequestRef, reason: "rerun" | "approve") => void | Promise<void>;
  /**
   * Refuses sessions a watch could not wake (not hosted here, delegated children); set by the
   * watch engine. Every watch start goes through it, whichever client or tool asks.
   */
  canWatch?: (sessionId: string) => Promise<void>;
  private readonly provider: PullRequestProvider;
  private readonly storage: PullRequestStorage;
  private readonly projects: PullRequestServiceOptions["projects"];
  private readonly sessions: PullRequestServiceOptions["sessions"];
  private readonly git?: PullRequestGit;
  private readonly now: () => number;
  private readonly clock: () => number;
  private readonly tickMs: number;
  private readonly ownEnds = new Map<string, number>();
  private readonly knownStates = new Map<string, State>();
  private readonly branchReads = new Map<
    string,
    { at: number; promise: Promise<PullRequestSnapshot | null> }
  >();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopPruning: (() => void) | undefined;

  constructor(options: PullRequestServiceOptions) {
    this.provider = options.provider;
    this.storage = options.storage;
    this.projects = options.projects;
    this.sessions = options.sessions;
    this.git = options.git;
    // oxlint-disable-next-line no-restricted-properties -- timestamp: persisted link and watch times
    this.now = options.now ?? (() => Date.now());
    this.clock = options.clock ?? monotonicNow;
    this.tickMs = options.tickMs ?? SWEEP_TICK_MS;
    this.cache = new PullRequestReadCache({
      storage: options.storage,
      now: this.now,
      onError: (error) => log.warn("Pull request cache write failed", failureFields(error)),
    });
    this.links = new PullRequestLinks({
      storage: options.storage,
      archive: options.archive,
      now: this.now,
    });
    this.drafts = new ReviewDrafts({ storage: options.storage, now: this.now });
    this.rings = new PullRequestRefreshRings({ streamId: options.streamId, now: this.now });
    this.sweep = new PullRequestSweep({
      fingerprints: (refs, callOptions) => this.provider.fingerprints(refs, callOptions),
      links: () => this.links.list(),
      detail: (ref, mode) => this.sweepRead(ref, "detail", mode),
      activity: (ref, mode) => this.sweepRead(ref, "activity", mode),
      changed: (ref, projects, parts) => this.changed(ref, projects, "poll", parts),
      state: (ref, state) => this.recordState(ref, state),
      swept: async (ref, detail, activity) => await this.onSwept?.(ref, detail, activity),
      failed: async (ref, error) => await this.onSweepFailed?.(ref, error),
      clock: this.clock,
      warn: (message, error) => log.warn(message, failureFields(error)),
    });
  }

  set onRefresh(listener: ((projectId: string) => void) | undefined) {
    this.rings.onRefresh = listener;
  }

  get onRefresh(): ((projectId: string) => void) | undefined {
    return this.rings.onRefresh;
  }

  start(): void {
    if (this.timer) return;
    this.stopPruning = this.cache.startPruning();
    // Leftover guide checkouts of a stopped Host go before any new run starts.
    this.reviewGuides?.start();
    this.timer = setInterval(() => {
      void measure("pullRequests.sweep", () => this.sweep.tick()).catch((error: unknown) =>
        log.warn("Pull request sweep failed", failureFields(error)),
      );
    }, this.tickMs);
    this.timer.unref?.();
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    this.stopPruning?.();
    this.stopPruning = undefined;
    await this.reviewGuides?.close();
    await this.sweep.idle();
    await this.cache.flush();
  }

  // --- Access checks ----------------------------------------------------------------------

  async assertProject(projectId: string): Promise<void> {
    await this.projects.project(projectId);
  }

  async assertSessionMembership(projectId: string, sessionId: string): Promise<void> {
    let membership: { projectId: string } | undefined;
    if (this.sessions.membership) {
      membership = await this.sessions.membership(sessionId);
    } else if (this.storage.hasSessionProjectMembership) {
      membership = await this.storage.sessionProjectMembership(sessionId);
    } else {
      const session = await this.sessions.session(sessionId);
      membership = { projectId: session.projectId };
    }
    if (!membership) throw new Error("Session not found on this machine");
    if (membership.projectId !== projectId) throw new Error("Session belongs to another project.");
  }

  // A move/delete already queued must settle before an external action or a link mutation.
  // Only the membership projection owns this scope, never the provider call.
  private assertMutationMembership(projectId: string, sessionId: string) {
    return this.storage.writeScope(() => this.assertSessionMembership(projectId, sessionId));
  }

  async assertSession(projectId: string, sessionId: string): Promise<HostSessionView> {
    await this.assertSessionMembership(projectId, sessionId);
    const session = await this.sessions.session(sessionId);
    if (session.projectId !== projectId) throw new Error("Session belongs to another project.");
    return session;
  }

  // --- Stream -----------------------------------------------------------------------------

  refreshSnapshot(projectId: string) {
    return this.rings.snapshot(projectId);
  }

  /** A wake the watch engine delivered; clients show it as a notification. */
  notice(projectId: string, notification: PullRequestWakeNotification, sessionId?: string): void {
    this.rings.notice(projectId, notification, sessionId);
  }

  /**
   * Marks a merge or close made through Bycoda: with `sessionId` an agent's tool call, whose
   * own watch then wakes no one; without it the owner's, which is no session's own (`endedBy`).
   * Returns the clear function for a write that failed.
   */
  markOwnEnd(ref: PullRequestRef, sessionId?: string): () => void {
    const key = ownEndKey(ref, sessionId);
    const until = this.clock() + OWN_END_MS;
    this.ownEnds.set(key, until);
    return () => {
      if (this.ownEnds.get(key) === until) this.ownEnds.delete(key);
    };
  }

  /**
   * Who ended `ref` through Bycoda, seen from `sessionId`'s watch: the session itself (its
   * tool call), the owner (an owner RPC with no acting session), or neither.
   */
  endedBy(ref: PullRequestRef, sessionId: string): "session" | "owner" | undefined {
    if (this.ownEndActive(ownEndKey(ref, sessionId))) return "session";
    if (this.ownEndActive(ownEndKey(ref))) return "owner";
    return undefined;
  }

  private ownEndActive(key: string): boolean {
    const until = this.ownEnds.get(key);
    if (until === undefined) return false;
    if (until > this.clock()) return true;
    this.ownEnds.delete(key);
    return false;
  }

  /** Tells every project that shows `ref` (and `projectIds`) which parts changed. */
  changed(
    ref: PullRequestRef,
    projectIds: Iterable<string>,
    reason: RefreshReason,
    parts: readonly RefreshPart[],
  ): void {
    const projects = new Set([...projectIds, ...this.sweep.projectsOf(ref)]);
    for (const projectId of projects) this.rings.change(projectId, ref, reason, parts);
  }

  // --- Reads ------------------------------------------------------------------------------

  async snapshots(
    projectId: string,
    refs: readonly PullRequestRef[],
    fresh = false,
  ): Promise<PullRequestsResult<"pullRequests.snapshot">> {
    const wanted = refs.slice(0, PULL_REQUEST_LIMITS.snapshotRefs);
    const pending: PullRequestRef[] = [];
    if (!fresh) {
      await this.cache.prefetch(
        wanted.filter((ref) => isPullRequestRef(ref)),
        ["snapshot"],
      );
    }
    for (const ref of wanted) {
      if (!isPullRequestRef(ref)) continue;
      const cached = fresh ? undefined : await this.cache.cached(ref, "snapshot");
      if (!cached || cached.expired) pending.push(ref);
    }
    // One GraphQL batch for every ref that needs GitHub; the cache keeps one read per ref.
    let batch: Promise<(PullRequestSnapshot | RefError)[]> | undefined;
    const load = async (ref: PullRequestRef) => {
      const index = pending.findIndex((entry) => samePullRequest(entry, ref));
      const results =
        index >= 0
          ? await (batch ??= this.provider.snapshots(pending, INTERACTIVE))
          : await this.provider.snapshots([ref], INTERACTIVE);
      const result = results[Math.max(index, 0)];
      if (!result) throw pullRequestError("NOT_FOUND", "GitHub returned no pull request.");
      if ("error" in result) throw new Error(result.error);
      return { value: result, headSha: result.headSha };
    };
    const settled = await Promise.allSettled(
      wanted.map(async (ref) => {
        checkedRef(ref);
        const read = await this.cache.read<PullRequestSnapshot>({
          ref,
          part: "snapshot",
          fresh,
          load: () => load(ref),
        });
        this.seen(projectId, ref, read.value.state);
        return withStale(read);
      }),
    );
    return {
      snapshots: settled.map((result, index) =>
        result.status === "fulfilled"
          ? result.value
          : { ref: wanted[index]!, error: errorText(result.reason) },
      ),
    };
  }

  /** The open or latest pull request of a checkout's branch (a worktree of the project). */
  async forBranch(
    projectId: string,
    cwd: string,
  ): Promise<PullRequestsResult<"pullRequests.forBranch">> {
    const project = await this.projects.project(projectId);
    const checkout = await this.projects.resolveWorktree(project.cwd, cwd);
    const snapshot = await this.branchSnapshot(checkout);
    if (snapshot) this.seen(projectId, snapshot.ref, snapshot.state);
    return { snapshot };
  }

  async detail(projectId: string, ref: PullRequestRef, fresh = false) {
    const read = await this.readDetail(checkedRef(ref), fresh, "interactive");
    this.seen(projectId, ref, read.value.state);
    return withStale(read);
  }

  async activity(projectId: string, ref: PullRequestRef, fresh = false) {
    const read = await this.readActivity(checkedRef(ref), fresh, "interactive");
    this.sweep.observe(projectId, ref);
    return withStale(read);
  }

  async threadComments(projectId: string, ref: PullRequestRef, threadId: string, cursor: string) {
    const result = await this.provider.threadComments(
      checkedRef(ref),
      threadId,
      cursor,
      INTERACTIVE,
    );
    this.sweep.observe(projectId, ref);
    return result;
  }

  async diff(
    projectId: string,
    ref: PullRequestRef,
    input: { commit?: string; fullContext?: boolean } = {},
  ): Promise<PullRequestDiff> {
    checkedRef(ref);
    if (input.commit !== undefined && !HEAD_SHA.test(input.commit))
      throw pullRequestError("FAILED", "commit must be a 40-character commit SHA.");
    const commit = input.commit?.toLowerCase();
    // A whole-PR diff is keyed by its base and head, so a push or a retarget reads a new one.
    // shortcut: snapshots carry the base branch, not its commit; key by `baseRefOid` once
    // snapshots read it, should a rewritten base branch ever serve an outdated diff.
    const variant = commit ? `commit:${commit}` : `pr:${await this.baseAndHead(ref)}`;
    const read = await this.cache.read<PullRequestDiff>({
      ref,
      part: "diff",
      variant,
      load: async () => ({
        value: await this.provider.diff(ref, commit ? { commit } : {}, INTERACTIVE),
      }),
    });
    this.sweep.observe(projectId, ref);
    return input.fullContext
      ? await this.fullContext(projectId, ref, read.value, variant)
      : read.value;
  }

  async checkLog(
    projectId: string,
    ref: PullRequestRef,
    checkId: string,
    tailLines?: number,
  ): Promise<CheckLog> {
    const check = await this.findCheck(checkedRef(ref), checkId);
    const read = await this.cache.read<CheckLog>({
      ref,
      part: "log",
      variant: `${checkId}:${tailLines ?? ""}`,
      load: async () => ({
        value: await this.provider.checkLog(ref, check, tailLines, INTERACTIVE),
        ...(finishedStatus(check) ? { ttlMs: FINISHED_LOG_TTL_MS } : {}),
      }),
    });
    this.sweep.observe(projectId, ref);
    return read.value;
  }

  async filesViewed(projectId: string, ref: PullRequestRef) {
    const read = await this.cache.read<FilesViewed>({
      ref: checkedRef(ref),
      part: "filesViewed",
      load: async () => {
        const value = await this.provider.filesViewed(ref, INTERACTIVE);
        return { value, headSha: value.headSha };
      },
    });
    this.sweep.observe(projectId, ref);
    return withStale(read);
  }

  async listLinks(projectId: string, sessionId?: string) {
    return await this.storage.readScope(async () => {
      if (sessionId) await this.assertSessionMembership(projectId, sessionId);
      const stored = await this.links.list(sessionId ? { sessionId } : { projectId });
      const limited = stored.slice(0, 1_000);
      await this.cache.prefetch(
        limited.map((link) => link.ref),
        ["snapshot", "detail"],
      );
      return {
        links: await Promise.all(limited.map((link) => this.decorate(link))),
      };
    });
  }

  quota(): PullRequestsResult<"pullRequests.quota"> {
    const quota = this.provider.quota();
    return {
      resources: quota.resources.slice(0, 50),
      ...(quota.pausedUntil !== undefined ? { pausedUntil: quota.pausedUntil } : {}),
    };
  }

  // --- Writes -----------------------------------------------------------------------------

  async checksRerun(
    projectId: string,
    ref: PullRequestRef,
    target: { checkIds: readonly string[] } | { failed: true },
  ): Promise<PullRequestsResult<"pullRequests.checksRerun">> {
    const detail = await this.freshDetail(checkedRef(ref));
    const notes: string[] = [];
    let checks: PullRequestCheck[];
    if ("checkIds" in target) {
      checks = [];
      for (const id of target.checkIds) {
        const check = detail.checkRuns.find((entry) => entry.id === id);
        if (check) checks.push(check);
        else notes.push(`${id}: not a check of the head commit.`);
      }
    } else
      checks = detail.checkRuns.filter(
        (check) => check.status === "failure" || check.status === "cancelled",
      );
    if (!checks.length)
      return { rerun: [], notes: notes.length ? notes : ["No failed checks to rerun."] };
    const result = await this.provider.rerunChecks(ref, checks, "failed" in target, INTERACTIVE);
    await this.mutated(
      projectId,
      ref,
      "rerun",
      ["snapshot", "detail", "checks"],
      ["snapshot", "detail", "checks", "log"],
    );
    await this.hook(() => this.onReopen?.(ref, "rerun"));
    return { rerun: result.rerun.slice(0, 100), notes: [...notes, ...result.notes].slice(0, 100) };
  }

  async setFilesViewed(
    projectId: string,
    ref: PullRequestRef,
    files: readonly { path: string; viewed: boolean }[],
  ): Promise<FilesViewed> {
    const value = await this.provider.setFilesViewed(
      checkedRef(ref),
      files.slice(0, PULL_REQUEST_LIMITS.filesViewedChanges),
      INTERACTIVE,
    );
    this.cache.write(ref, "filesViewed", { value, headSha: value.headSha });
    this.changed(ref, [projectId], "mutation", ["filesViewed"]);
    return value;
  }

  async action(
    projectId: string,
    ref: PullRequestRef,
    action: PullRequestAction,
    input: {
      expectedHeadSha: string;
      method?: MergeMethod;
      /** The agent session acting through a tool; without it the owner acts. */
      sessionId?: string;
    },
  ): Promise<PullRequestDetail> {
    checkedRef(ref);
    const expected = expectedSha(input.expectedHeadSha);
    if (HEAD_BOUND_ACTIONS.has(action)) await this.assertHead(ref, expected);
    // An auto-merge ends the pull request later; that end counts as this write's if it is soon.
    const ends = action === "merge" || action === "close" || action === "enable-auto-merge";
    const clearOwnEnd = ends ? this.markOwnEnd(ref, input.sessionId) : undefined;
    try {
      await this.provider.action(
        ref,
        action,
        { expectedHeadSha: expected, ...(input.method ? { method: input.method } : {}) },
        INTERACTIVE,
      );
    } catch (error) {
      clearOwnEnd?.();
      throw error;
    }
    const pushed = action === "update-branch";
    const parts: RefreshPart[] = pushed
      ? ["snapshot", "detail", "checks", "diff", "filesViewed", "activity"]
      : ["snapshot", "detail", "checks"];
    await this.invalidate(ref, pushed ? undefined : ["snapshot", "detail", "checks"]);
    const detail = await this.readDetail(ref, true, "interactive");
    this.seen(projectId, ref, detail.value.state);
    this.changed(ref, [projectId], pushed ? "push" : "mutation", parts);
    if (action === "approve-workflows") await this.hook(() => this.onReopen?.(ref, "approve"));
    return withStale(detail);
  }

  async comment(
    projectId: string,
    ref: PullRequestRef,
    body: string,
    threadId?: string,
  ): Promise<{ comment: PrComment }> {
    const comment = await this.provider.comment(checkedRef(ref), body, threadId, INTERACTIVE);
    await this.mutated(projectId, ref, "mutation", ["activity"], ["activity"]);
    return { comment };
  }

  async resolveThread(projectId: string, ref: PullRequestRef, threadId: string, resolved: boolean) {
    const result = await this.provider.resolveThread(
      checkedRef(ref),
      threadId,
      resolved,
      INTERACTIVE,
    );
    await this.mutated(projectId, ref, "mutation", ["activity"], ["activity"]);
    return result;
  }

  async reaction(
    projectId: string,
    ref: PullRequestRef,
    subjectId: string,
    content: ReactionContent,
    op: "add" | "remove",
  ) {
    const result = await this.provider.reaction(
      checkedRef(ref),
      subjectId,
      content,
      op,
      INTERACTIVE,
    );
    await this.mutated(projectId, ref, "mutation", ["activity", "detail"], ["activity", "detail"]);
    return result;
  }

  async reviewers(
    projectId: string,
    params: PullRequestsParams<"pullRequests.reviewers">,
  ): Promise<PullRequestsResult<"pullRequests.reviewers">> {
    const ref = checkedRef(params.ref);
    if (params.op === "candidates") {
      const [detail, candidates] = await Promise.all([
        this.readDetail(ref, false, "interactive"),
        this.cache.read({
          ref,
          part: "candidates",
          variant: `reviewers:${params.query ?? ""}`,
          load: async () => ({
            value: await this.provider.reviewerCandidates(ref, params.query, INTERACTIVE),
          }),
        }),
      ]);
      this.sweep.observe(projectId, ref);
      return { reviewers: detail.value.reviewers, candidates: candidates.value.slice(0, 500) };
    }
    await this.provider.setReviewers(ref, params.op, params.values, INTERACTIVE);
    await this.invalidate(ref, ["snapshot", "detail"]);
    const detail = await this.readDetail(ref, true, "interactive");
    this.changed(ref, [projectId], "mutation", ["snapshot", "detail"]);
    return { reviewers: detail.value.reviewers };
  }

  async labels(
    projectId: string,
    params: PullRequestsParams<"pullRequests.labels">,
  ): Promise<PullRequestsResult<"pullRequests.labels">> {
    const ref = checkedRef(params.ref);
    if (params.op === "candidates") {
      const [detail, candidates] = await Promise.all([
        this.readDetail(ref, false, "interactive"),
        this.cache.read({
          ref,
          part: "candidates",
          variant: `labels:${params.query ?? ""}`,
          load: async () => ({
            value: await this.provider.labelCandidates(ref, params.query, INTERACTIVE),
          }),
        }),
      ]);
      this.sweep.observe(projectId, ref);
      return { labels: detail.value.labels, candidates: candidates.value.slice(0, 500) };
    }
    const labels = await this.provider.setLabels(ref, params.op, params.values, INTERACTIVE);
    await this.mutated(projectId, ref, "mutation", ["snapshot", "detail"], ["snapshot", "detail"]);
    return { labels: labels.slice(0, 100) };
  }

  async draft(ref: PullRequestRef): Promise<{ draft: ReviewDraft | null }> {
    return { draft: await this.drafts.get(checkedRef(ref)) };
  }

  async setDraft(
    projectId: string,
    input: Omit<ReviewDraft, "updatedAt">,
  ): Promise<{ draft: ReviewDraft }> {
    const draft = await this.drafts.set({ ...input, ref: checkedRef(input.ref) });
    this.changed(input.ref, [projectId], "mutation", ["draft"]);
    return { draft };
  }

  async discardDraft(projectId: string, ref: PullRequestRef): Promise<{ discarded: boolean }> {
    const discarded = await this.drafts.discard(checkedRef(ref));
    if (discarded) this.changed(ref, [projectId], "mutation", ["draft"]);
    return { discarded };
  }

  /**
   * Posts a review on `expectedHeadSha` after a fresh head read, then drops its draft when the
   * review carried the draft's line comments.
   */
  async submitReview(
    projectId: string,
    ref: PullRequestRef,
    review: {
      expectedHeadSha: string;
      verdict: ReviewVerdict;
      body: string;
      comments?: readonly ReviewDraftComment[];
    },
  ): Promise<{ reviewId: string; url?: string }> {
    checkedRef(ref);
    const expected = expectedSha(review.expectedHeadSha);
    await this.assertHead(ref, expected);
    const comments = (review.comments ?? []).slice(0, PULL_REQUEST_LIMITS.reviewComments);
    const result = await this.provider.submitReview(
      ref,
      {
        expectedHeadSha: expected,
        verdict: review.verdict,
        body: review.body,
        ...(comments.length ? { comments } : {}),
      },
      INTERACTIVE,
    );
    // Only a review that carried the draft's line comments uses the draft up.
    await this.drafts
      .discardSubmitted(ref, expected, comments)
      .catch((error: unknown) => log.warn("Review draft discard failed", failureFields(error)));
    await this.mutated(
      projectId,
      ref,
      "mutation",
      ["snapshot", "detail", "activity", "draft"],
      ["snapshot", "detail", "activity"],
    );
    return result;
  }

  /** Changes a pull request's title and/or body. */
  async edit(
    projectId: string,
    ref: PullRequestRef,
    input: { title?: string; body?: string },
  ): Promise<void> {
    await this.provider.editPullRequest(checkedRef(ref), input, INTERACTIVE);
    await this.mutated(projectId, ref, "mutation", ["snapshot", "detail"], ["snapshot", "detail"]);
  }

  /** A page of the project repository's pull requests (`upstream` before `origin`). */
  async list(
    projectId: string,
    input: Omit<ListPullRequestsInput, "repo">,
  ): Promise<{ repo: string; items: PullRequestListItem[]; total: number; nextCursor?: string }> {
    const { cwd } = await this.projects.project(projectId);
    const remotes = this.git ? await this.git.githubRemotes(cwd) : {};
    const repo = remotes.upstream ?? remotes.origin;
    if (!repo) throw new Error("This project has no github.com remote.");
    return { repo, ...(await this.provider.listPullRequests({ ...input, repo }, INTERACTIVE)) };
  }

  /**
   * Where a pull request from the session's checkout goes: the repository (`upstream` when it is
   * a fork's parent), the head (`owner:branch` for a fork) and the base (`base`, else the
   * remote's default branch).
   */
  async createTarget(
    projectId: string,
    sessionId: string,
    input: { base?: string; head?: string },
  ): Promise<{
    checkout: string;
    branch: string | null;
    repo: string;
    head: string;
    base: string;
  }> {
    const session = await this.assertSession(projectId, sessionId);
    const git = this.git;
    if (!git) throw pullRequestError("UNSUPPORTED", "This Host cannot read Git checkouts.");
    const project = await this.projects.project(projectId);
    const checkout = await this.projects.resolveWorktree(
      project.cwd,
      sessionWorkCwd(session.session),
    );
    const [branch, { origin, upstream, originRemote, upstreamRemote }] = await Promise.all([
      git.branch(checkout),
      git.githubRemotes(checkout),
    ]);
    const fork = !!upstream && upstream.toLowerCase() !== origin?.toLowerCase();
    const repo = fork ? upstream : origin;
    if (!repo) throw new Error("This checkout has no github.com remote.");
    const headBranch = input.head ?? branch;
    if (!headBranch) throw new Error("HEAD is detached: check out a branch or pass head.");
    const head =
      fork && origin && !headBranch.includes(":")
        ? `${origin.split("/")[0]}:${headBranch}`
        : headBranch;
    const baseRemote = fork ? (upstreamRemote ?? "upstream") : (originRemote ?? "origin");
    const base = input.base ?? (await git.defaultBranch?.(checkout, baseRemote)) ?? null;
    if (!base) throw new Error(`The default branch of ${repo} is unknown here; pass base.`);
    return { checkout, branch, repo, head, base };
  }

  /** Opens a pull request and links it to the session that asked (`source: "created"`). */
  async create(
    projectId: string,
    sessionId: string,
    input: CreatePullRequestInput,
  ): Promise<{ link: SessionPullRequestLink; labelError?: string }> {
    await this.assertMutationMembership(projectId, sessionId);
    const created = await this.provider.createPullRequest(input, INTERACTIVE);
    const branch = input.head.includes(":")
      ? input.head.slice(input.head.indexOf(":") + 1)
      : input.head;
    for (const key of this.branchReads.keys()) {
      if (key.endsWith(`\n${branch}`)) this.branchReads.delete(key);
    }
    const { link } = await this.linkSet(projectId, sessionId, created.ref, "created");
    return { link, ...(created.labelError ? { labelError: created.labelError } : {}) };
  }

  // --- Links and watches ------------------------------------------------------------------

  async linkSet(
    projectId: string,
    sessionId: string,
    ref: PullRequestRef,
    source: PullRequestLinkSource = "user",
  ): Promise<{ link: SessionPullRequestLink }> {
    await this.assertMutationMembership(projectId, sessionId);
    const state = await this.stateForLink(projectId, checkedRef(ref));
    const { link } = await this.links.add({
      sessionId,
      projectId,
      ref,
      source,
      ...(state ? { state } : {}),
    });
    this.changed(ref, [projectId], "mutation", ["links"]);
    return { link: await this.decorate(link) };
  }

  async linkRemove(
    projectId: string,
    sessionId: string,
    ref: PullRequestRef,
  ): Promise<{ removed: boolean }> {
    await this.assertMutationMembership(projectId, sessionId);
    const link = await this.links.find(sessionId, checkedRef(ref));
    if (!link) return { removed: false };
    const removed = !!(await this.links.remove(link.id));
    if (removed) this.changed(ref, [projectId], "mutation", ["links"]);
    return { removed };
  }

  /** Starts, retargets or stops a link's watch. Only the watch state is stored here. */
  async watchSet(
    projectId: string,
    input: {
      linkId: string;
      watching: boolean;
      until?: PullRequestWatch["until"];
      startedBy?: PullRequestWatch["startedBy"];
    },
  ): Promise<{ link: SessionPullRequestLink }> {
    const link = await this.links.get(input.linkId);
    if (!link || link.projectId !== projectId)
      throw pullRequestError("NOT_FOUND", "This pull request link no longer exists.");
    let next: StoredPullRequestLink = link;
    if (!input.watching) next = (await this.links.endWatch(link.id, "stopped")) ?? link;
    else if (link.watch) {
      const until = input.until;
      if (until && until !== link.watch.until)
        next = (await this.links.updateWatch(link.id, (watch) => ({ ...watch, until }))) ?? link;
    } else {
      await this.canWatch?.(link.sessionId);
      next = await this.links.startWatch(
        link.id,
        createWatch({
          startedAt: this.now(),
          startedBy: input.startedBy ?? "user",
          until: input.until ?? "checks",
          snapshot: await this.cachedSnapshot(link.ref),
        }),
      );
    }
    this.changed(link.ref, [projectId], "watch", ["links"]);
    return { link: await this.decorate(next) };
  }

  /** A deleted session: its links (and their place in the poll) go. */
  async sessionDeleted(sessionId: string): Promise<void> {
    for (const link of await this.links.removeSession(sessionId))
      this.changed(link.ref, [link.projectId], "watch", ["links"]);
  }

  /** An archived session: its watches end quietly, its links stay. */
  async sessionArchived(sessionId: string): Promise<void> {
    for (const link of await this.links.list({ sessionId })) {
      if (!link.watch) continue;
      await this.links.endWatch(link.id, "archived");
      this.changed(link.ref, [link.projectId], "watch", ["links"]);
    }
  }

  // --- Mobile's original trio -------------------------------------------------------------

  /** Links and watches a pull request for a session; `watchId` is the link id. */
  async legacyLink(
    projectId: string,
    sessionId: string,
    input: { number?: number; url?: string },
  ): Promise<z.output<typeof PullRequestsLinkResultSchema>> {
    let session: HostSessionView | undefined;
    if (input.url !== undefined || input.number !== undefined)
      await this.assertMutationMembership(projectId, sessionId);
    else session = await this.assertSession(projectId, sessionId);
    await this.canWatch?.(sessionId);
    const ref = await this.legacyTarget(projectId, session, input);
    const [read] = (await this.snapshots(projectId, [ref])).snapshots;
    if (!read || "error" in read)
      throw new Error(read?.error ?? "The pull request could not be read.");
    if (read.state !== "open") throw new Error(`This pull request is already ${read.state}.`);
    const added = await this.links.add({
      sessionId,
      projectId,
      ref: read.ref,
      source: "user",
      state: read.state,
    });
    const link = added.link.watch
      ? added.link
      : await this.links.startWatch(
          added.link.id,
          createWatch({
            startedAt: this.now(),
            startedBy: "user",
            until: "checks",
            snapshot: read,
          }),
        );
    this.changed(link.ref, [projectId], "watch", ["links"]);
    return {
      watchId: link.id,
      number: link.ref.number,
      url: link.url,
      state: read.state.toUpperCase(),
    };
  }

  /** Removes one of the session's own links; another session's id returns false. */
  async legacyUnlink(projectId: string, sessionId: string, watchId: string) {
    await this.assertMutationMembership(projectId, sessionId);
    const link = await this.links.get(watchId);
    if (!link || link.sessionId !== sessionId) return { removed: false };
    const removed = !!(await this.links.remove(link.id));
    if (removed) this.changed(link.ref, [projectId], "mutation", ["links"]);
    return { removed };
  }

  async legacyLinked(projectId: string, sessionId: string): Promise<LegacyLinked> {
    return await this.storage.readScope(async () => {
      await this.assertSessionMembership(projectId, sessionId);
      const limited = (await this.links.list({ sessionId })).slice(0, 1_000);
      await this.cache.prefetch(
        limited.map((link) => link.ref),
        ["snapshot", "detail"],
      );
      const watches: LegacyWatchView[] = [];
      for (const link of limited) {
        const snapshot = await this.cachedSnapshot(link.ref);
        watches.push({
          watchId: link.id,
          number: link.ref.number,
          url: link.url,
          state: snapshot ? snapshot.state.toUpperCase() : "unknown",
          ...(snapshot ? { snapshot } : {}),
          ...(link.watch?.lastError ? { lastError: link.watch.lastError } : {}),
        });
      }
      return { watches };
    });
  }

  /** The pull request a session names: `url`, `number` in the project's repository, or the
   * pull request of the session's branch. */
  async sessionTarget(
    projectId: string,
    sessionId: string,
    input: { number?: number; url?: string },
  ): Promise<PullRequestRef> {
    if (input.url !== undefined || input.number !== undefined) {
      await this.assertSessionMembership(projectId, sessionId);
      return await this.legacyTarget(projectId, undefined, input);
    }
    const session = await this.assertSession(projectId, sessionId);
    return await this.legacyTarget(projectId, session, input);
  }

  // --- Internals --------------------------------------------------------------------------

  private async legacyTarget(
    projectId: string,
    session: HostSessionView | undefined,
    input: { number?: number; url?: string },
  ): Promise<PullRequestRef> {
    if (input.url !== undefined) {
      const parsed = parsePullRequestUrl(input.url);
      if (!parsed) throw new Error("url must be a github.com pull request link.");
      if (input.number !== undefined && input.number !== parsed.number)
        throw new Error("number does not match url.");
      return parsed.ref;
    }
    const project = await this.projects.project(projectId);
    if (input.number !== undefined) {
      const remotes = this.git ? await this.git.githubRemotes(project.cwd) : {};
      const repo = remotes.upstream ?? remotes.origin;
      if (!repo) throw new Error("This project has no github.com remote.");
      return { host: "github.com", repo, number: input.number };
    }
    if (!session) throw new Error("Session not found on this machine");
    const checkout = await this.projects.resolveWorktree(
      project.cwd,
      sessionWorkCwd(session.session),
    );
    const snapshot = await this.branchSnapshot(checkout);
    if (!snapshot) throw new Error("No pull request exists for this session's branch.");
    return snapshot.ref;
  }

  private seen(projectId: string, ref: PullRequestRef, state: State): void {
    this.sweep.observe(projectId, ref);
    this.noteState(ref, state);
  }

  /** Records a state in the background; `recordState` logs its own failures. */
  private noteState(ref: PullRequestRef, state: State): void {
    this.recordState(ref, state).catch((error: unknown) =>
      log.warn("Pull request state could not be recorded", failureFields(error)),
    );
  }

  /** Feeds auto-archive (`session_archive_pr_links`) when a pull request's state changes. */
  private async recordState(ref: PullRequestRef, state: State): Promise<void> {
    const key = pullRequestKey(ref);
    if (this.knownStates.get(key) === state) return;
    if (this.knownStates.size >= KNOWN_STATES_LIMIT) this.knownStates.clear();
    this.knownStates.set(key, state);
    this.sweep.noteState(ref, state);
    try {
      await this.links.recordState(ref, state);
    } catch (error) {
      this.knownStates.delete(key);
      log.warn("Pull request archive state could not be recorded", failureFields(error));
    }
  }

  private async readDetail(
    ref: PullRequestRef,
    fresh: boolean,
    mode: Mode,
  ): Promise<CacheRead<PullRequestDetail>> {
    return await this.cache.read<PullRequestDetail>({
      ref,
      part: "detail",
      fresh,
      load: async () => {
        // A write during this read expires the pull request; its snapshot must not come back.
        const since = this.cache.generationOf(ref);
        const value = await this.provider.detail(ref, { mode });
        this.cache.write(
          ref,
          "snapshot",
          { value: snapshotOf(value), headSha: value.headSha },
          { since },
        );
        return { value, headSha: value.headSha };
      },
    });
  }

  private async readActivity(
    ref: PullRequestRef,
    fresh: boolean,
    mode: Mode,
  ): Promise<CacheRead<PullRequestActivity>> {
    return await this.cache.read<PullRequestActivity>({
      ref,
      part: "activity",
      fresh,
      load: async () => ({ value: await this.provider.activity(ref, { mode }) }),
    });
  }

  /** The poll's reads (`SweepReadMode`); a failure answers with its error text. */
  private async sweepRead<P extends "detail" | "activity">(
    ref: PullRequestRef,
    part: P,
    mode: SweepReadMode,
  ): Promise<SweepRead<P extends "detail" ? PullRequestDetail : PullRequestActivity>> {
    type Value = P extends "detail" ? PullRequestDetail : PullRequestActivity;
    try {
      if (mode === "cached") {
        const cached = await this.cache.cached<Value>(ref, part);
        if (cached) return { value: cached.value, stale: false };
      }
      const fresh = mode === "fresh";
      const read =
        part === "detail"
          ? await this.readDetail(ref, fresh, "background")
          : await this.readActivity(ref, fresh, "background");
      if (part === "detail" && !read.stale)
        this.noteState(ref, (read.value as PullRequestDetail).state);
      return { value: read.value as Value, stale: read.stale };
    } catch (error) {
      log.warn(`Pull request ${part} read failed`, failureFields(error));
      return { error: errorText(error) };
    }
  }

  /** A fresh detail straight from GitHub, never the stale fallback. */
  private async freshDetail(ref: PullRequestRef): Promise<PullRequestDetail> {
    // A write during this read expires the pull request; this value must not come back.
    const since = this.cache.generationOf(ref);
    const detail = await this.provider.detail(ref, INTERACTIVE);
    this.cache.write(ref, "detail", { value: detail, headSha: detail.headSha }, { since });
    this.cache.write(
      ref,
      "snapshot",
      { value: snapshotOf(detail), headSha: detail.headSha },
      { since },
    );
    this.noteState(ref, detail.state);
    return detail;
  }

  private async assertHead(ref: PullRequestRef, expected: string): Promise<void> {
    const detail = await this.freshDetail(ref);
    if (detail.headSha.toLowerCase() !== expected)
      throw pullRequestError(
        "HEAD_MOVED",
        `The pull request's head is now ${detail.headSha.slice(0, 7)}; read it again first.`,
      );
  }

  /** `base..head` of the pull request's current snapshot, the whole-PR diff's cache variant. */
  private async baseAndHead(ref: PullRequestRef): Promise<string> {
    const { baseBranch, headSha } = await this.currentSnapshot(ref);
    return `${baseBranch}..${headSha}`;
  }

  private async currentSnapshot(ref: PullRequestRef): Promise<PullRequestSnapshot> {
    const cached = await this.cache.cached<PullRequestSnapshot>(ref, "snapshot");
    if (cached && !cached.expired) return cached.value;
    const read = await this.cache.read<PullRequestSnapshot>({
      ref,
      part: "snapshot",
      load: async () => {
        const [result] = await this.provider.snapshots([ref], INTERACTIVE);
        if (!result) throw pullRequestError("NOT_FOUND", "GitHub returned no pull request.");
        if ("error" in result) throw new Error(result.error);
        return { value: result, headSha: result.headSha };
      },
    });
    return read.value;
  }

  /** The cached snapshot, or the snapshot part of a cached detail; never reads GitHub. */
  private async cachedSnapshot(ref: PullRequestRef): Promise<PullRequestSnapshot | undefined> {
    const snapshot = await this.cache.cached<PullRequestSnapshot>(ref, "snapshot");
    if (snapshot) return snapshot.value;
    const detail = await this.cache.cached<PullRequestDetail>(ref, "detail");
    return detail ? snapshotOf(detail.value) : undefined;
  }

  private async decorate(link: StoredPullRequestLink): Promise<SessionPullRequestLink> {
    const snapshot = await this.cachedSnapshot(link.ref);
    return snapshot ? { ...link, snapshot } : link;
  }

  /** The state to record with a new link. A missing pull request refuses the link. */
  private async stateForLink(projectId: string, ref: PullRequestRef): Promise<State | undefined> {
    const [read] = (await this.snapshots(projectId, [ref])).snapshots;
    if (read && !("error" in read)) return read.state;
    const reason = read ? pullRequestErrorReason(read.error) : null;
    if (read && (reason === "NOT_FOUND" || reason === "FORBIDDEN" || reason === "UNSUPPORTED"))
      throw new Error(read.error);
    // Rate limits and outages still link; the poll reads the state later.
    return undefined;
  }

  private async findCheck(ref: PullRequestRef, checkId: string): Promise<PullRequestCheck> {
    const detail = (await this.readDetail(ref, false, "interactive")).value;
    const found = detail.checkRuns.find((check) => check.id === checkId);
    if (found) return found;
    // Detail lists the rollup's first contexts; REST lists every check of the head.
    const required = new Set(
      detail.checkRuns.filter((check) => check.required).map((check) => check.name),
    );
    const checks = await this.cache.read<PullRequestCheck[]>({
      ref,
      part: "checks",
      variant: detail.headSha,
      load: async () => ({
        value: await this.provider.checks(ref, detail.headSha, required, INTERACTIVE),
        headSha: detail.headSha,
      }),
    });
    const check = checks.value.find((entry) => entry.id === checkId);
    if (!check)
      throw pullRequestError("NOT_FOUND", "This check is not on the pull request's head commit.");
    return check;
  }

  /** Whole files as context from the project checkout when it has both commits. */
  private async fullContext(
    projectId: string,
    ref: PullRequestRef,
    diff: PullRequestDiff,
    variant: string,
  ): Promise<PullRequestDiff> {
    const git = this.git;
    const head = diff.commit ?? diff.headSha;
    if (!git || !HEAD_SHA.test(diff.baseSha) || !HEAD_SHA.test(head)) return diff;
    try {
      const read = await this.cache.read<PullRequestDiff>({
        ref,
        part: "diff",
        variant: `${variant}:full`,
        load: async () => {
          const { cwd } = await this.projects.project(projectId);
          if (!(await git.hasCommits(cwd, [diff.baseSha, head])))
            throw new Error("The checkout lacks the pull request's commits.");
          const capped = capPatch(
            await git.fullDiff(cwd, diff.baseSha, head, diff.commit === undefined),
          );
          return { value: { ...diff, patch: capped.patch, truncated: capped.truncated } };
        },
      });
      return read.value;
    } catch {
      // The provider's diff, with GitHub's context lines, is the answer then.
      return diff;
    }
  }

  private async branchSnapshot(checkout: string): Promise<PullRequestSnapshot | null> {
    const git = this.git;
    if (!git) return null;
    const branch = await git.branch(checkout);
    if (!branch) return null;
    const key = `${checkout}\n${branch}`;
    const now = this.clock();
    for (const [entry, read] of this.branchReads)
      if (now - read.at >= BRANCH_READ_MS) this.branchReads.delete(entry);
    const current = this.branchReads.get(key);
    if (current) return await current.promise;
    const promise = (async () => {
      const { origin, upstream } = await git.githubRemotes(checkout, branch);
      let snapshot: PullRequestSnapshot | null = null;
      // A fork's pull request lives in the upstream repository, headed by the fork's owner.
      if (upstream && upstream.toLowerCase() !== origin?.toLowerCase())
        snapshot = await this.provider.forBranch(upstream, branch, {
          ...INTERACTIVE,
          ...(origin ? { headOwner: origin.split("/")[0] } : {}),
        });
      if (!snapshot && origin)
        snapshot = await this.provider.forBranch(origin, branch, INTERACTIVE);
      if (snapshot)
        this.cache.write(snapshot.ref, "snapshot", { value: snapshot, headSha: snapshot.headSha });
      return snapshot;
    })();
    this.branchReads.set(key, { at: now, promise });
    // Only a found pull request is reused: "none yet" must not hide one created moments later.
    const forget = () => {
      if (this.branchReads.get(key)?.promise === promise) this.branchReads.delete(key);
    };
    promise.then((snapshot) => {
      if (!snapshot) forget();
    }, forget);
    return await promise;
  }

  private async mutated(
    projectId: string,
    ref: PullRequestRef,
    reason: RefreshReason,
    parts: RefreshPart[],
    cacheParts: CachePart[],
  ): Promise<void> {
    await this.invalidate(ref, cacheParts);
    this.changed(ref, [projectId], reason, parts);
  }

  /** Expires cached parts after a write, and tells the poll its cached reads are outdated. */
  private async invalidate(ref: PullRequestRef, parts?: CachePart[]): Promise<void> {
    const has = (...wanted: CachePart[]) => !parts || wanted.some((part) => parts.includes(part));
    this.sweep.expire(ref, {
      detail: has("snapshot", "detail", "checks"),
      activity: has("activity"),
    });
    await this.cache.invalidate(ref, parts);
  }

  private async hook(work: () => unknown): Promise<void> {
    try {
      await work();
    } catch (error) {
      log.warn("Pull request watch hook failed", failureFields(error));
    }
  }
}
