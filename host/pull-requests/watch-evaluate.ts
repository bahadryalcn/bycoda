import { createHash } from "node:crypto";
import { truncateCodeUnits, truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { isoTimestamp } from "../../src/shared/lib/time/timestamps";
import {
  pullRequestErrorReason,
  type PrComment,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestWakeNotification,
  type PullRequestWatch,
  type PullRequestWatchEndReason,
  type WatchEvent,
} from "../../src/shared/model/host-contracts/pull-requests";

/** A watch waiting for checks on a head with none says so after this long. */
export const NO_CHECKS_MINUTES = 15;
/** Consecutive wakes that carry only comments before the watch stops itself. */
export const COMMENT_WAKE_CAP = 10;
/**
 * Consecutive failed reads before the watch ends as unreadable; rate limits, network and
 * sign-in failures excluded (`PASSING_FAILURES`).
 */
export const UNREADABLE_FAILURES = 8;
/** Checks and comments one event names. */
const EVENT_ITEMS = 10;
/** Events one pending wake keeps (the notification schema allows 20). */
const PENDING_EVENTS = 20;
const SNIPPET_GRAPHEMES = 200;
const STORED_IDS = 1_000;

export type WatchEvaluation = {
  watch: PullRequestWatch;
  /** What to tell the session; empty when nothing new happened. */
  events: WatchEvent[];
  /** The watch ends; with events, after the final wake is delivered. */
  end?: PullRequestWatchEndReason;
  /** What to show in the session without waking it, for a watch that ends quietly. */
  notice?: WatchEvent[];
};

type FailedCheck = Extract<WatchEvent, { kind: "checks-failed" }>["failed"][number];
type RemarkItem = Extract<WatchEvent, { kind: "remarks" }>["items"][number];

const running = (check: PullRequestCheck) =>
  check.status === "pending" || check.status === "running";
const failed = (check: PullRequestCheck) =>
  check.status === "failure" || check.status === "cancelled";
const passed = (check: PullRequestCheck) =>
  check.status === "success" || check.status === "skipped" || check.status === "neutral";
/** A workflow run waiting for approval holds every check it would add. */
const holdKey = (check: PullRequestCheck) => (check.runId ? `run:${check.runId}` : check.id);

const unique = (values: readonly string[]) => [...new Set(values)];
const capIds = (values: readonly string[]) => unique(values).slice(-STORED_IDS);
const clip = (text: string, max: number) => truncateCodeUnits(truncateGraphemes(text, max), max);

function failedList(checks: readonly PullRequestCheck[]): FailedCheck[] {
  return checks.slice(0, EVENT_ITEMS).map((check) => ({
    name: clip(check.name, 200),
    ...(check.url ? { url: check.url } : {}),
  }));
}

function names(checks: readonly PullRequestCheck[]): string[] {
  return unique(checks.map((check) => clip(check.name, 200))).slice(0, EVENT_ITEMS);
}

/** Whether the watch still holds the session: the composer line and the session's wake source. */
export function watchHolds(watch: PullRequestWatch): boolean {
  if (pendingEnd(watch)) return false;
  return watch.until === "merged" || watch.baseline !== "done" || watch.checksPending;
}

/** Whether a wake carries only comments and reviews. */
export function onlyRemarks(events: readonly WatchEvent[]): boolean {
  return events.length > 0 && events.every((event) => event.kind === "remarks");
}

/**
 * How a watch whose final wake still waits will end, read from that wake. A comment-only wake
 * that would be the tenth delivered in a row is final too.
 */
export function pendingEnd(watch: PullRequestWatch): PullRequestWatchEndReason | undefined {
  const events = watch.pending?.events ?? [];
  if (events.some((event) => event.kind === "merged")) return "merged";
  if (events.some((event) => event.kind === "closed")) return "closed";
  if (events.some((event) => event.kind === "unreadable")) return "unreadable";
  if (onlyRemarks(events) && watch.commentWakes + 1 >= COMMENT_WAKE_CAP) return "comment-cap";
  return undefined;
}

/** A delivered wake: counts it, and counts consecutive comment-only wakes toward the cap. */
export function deliveredWake(watch: PullRequestWatch): PullRequestWatch {
  const events = watch.pending?.events ?? [];
  const next: PullRequestWatch = {
    ...watch,
    commentWakes: onlyRemarks(events) ? watch.commentWakes + 1 : 0,
    wakesDelivered: (watch.wakesDelivered ?? 0) + 1,
  };
  delete next.pending;
  delete next.lastError;
  return next;
}

/** A new head forgets what was told about the old one and waits for its checks. */
function moveHead(watch: PullRequestWatch, headSha: string, now: number): PullRequestWatch {
  return {
    ...watch,
    headSha,
    toldFailed: [],
    toldPassed: [],
    owedChecks: [],
    approvalAnnounced: false,
    approvalHolds: [],
    conflictTold: false,
    behindTold: false,
    checksPending: true,
    checksAwaitedSince: now,
    commentWakes: 0,
  };
}

/** Checks run again (rerun, approved workflows, a push Bycoda made): wait for them anew. */
export function reopenWatch(watch: PullRequestWatch, now: number): PullRequestWatch {
  return {
    ...watch,
    checksPending: true,
    checksAwaitedSince: now,
    toldPassed: [],
    owedChecks: [],
    approvalAnnounced: false,
    approvalHolds: [],
  };
}

function evaluateChecks(
  watch: PullRequestWatch,
  detail: PullRequestDetail,
  silent: boolean,
  now: number,
): { watch: PullRequestWatch; events: WatchEvent[] } {
  const runs = detail.checkRuns;
  const required = runs.filter((check) => check.required);
  // The gate: required checks when the repository has any, else every check.
  const gate = required.length ? required : runs;
  const advisory = required.length ? runs.filter((check) => !check.required) : [];
  const gateRunning = gate.filter(running);
  const gateFailed = gate.filter(failed);
  const awaiting = runs.filter((check) => check.status === "action-required");
  const holds = unique(awaiting.map(holdKey));
  const runningIds = new Set(runs.filter(running).map((check) => check.id));
  const events: WatchEvent[] = [];
  // A told failure that runs again may be told again.
  let toldFailed = watch.toldFailed.filter((id) => !runningIds.has(id));
  let { approvalAnnounced, toldPassed, owedChecks } = watch;

  if (awaiting.length && !approvalAnnounced) {
    if (!silent) events.push({ kind: "checks-awaiting-approval", checks: names(awaiting) });
    approvalAnnounced = true;
  }

  const settled = gateRunning.length === 0 && holds.length === 0;
  const toldBefore = gateFailed.filter((check) => toldFailed.includes(check.id));
  const fresh = gateFailed.filter((check) => !toldFailed.includes(check.id));
  if (!silent) {
    // A failure told while others still ran: the final tally once the gate settles.
    if (settled && watch.checksPending && gateFailed.length && toldBefore.length)
      events.push({
        kind: "checks-finished",
        passed: gate.filter(passed).length,
        failing: failedList(gateFailed),
      });
    else if (fresh.length) events.push({ kind: "checks-failed", failed: failedList(fresh) });
  }
  toldFailed = capIds([...toldFailed, ...gateFailed.map((check) => check.id)]);

  if (settled && gate.length && !gateFailed.length && !toldPassed.length) {
    if (!silent)
      events.push({ kind: "checks-passed", count: gate.length, required: required.length > 0 });
    toldPassed = capIds(gate.map((check) => check.id));
    owedChecks = silent ? [] : capIds(advisory.filter(running).map((check) => check.id));
  } else if (owedChecks.length && !advisory.some(running)) {
    // Advisory checks still ran when the gate passed; one more word once they all settle green.
    if (!silent && !advisory.some(failed) && holds.length === 0)
      events.push({ kind: "checks-passed", count: runs.filter(passed).length, required: false });
    owedChecks = [];
  }

  let { checksPending, checksAwaitedSince } = watch;
  if (runs.length === 0) {
    // The no-checks clock runs from a head move or a rerun, never from the watch's start.
    const since = checksAwaitedSince;
    if (since === undefined) checksPending = false;
    else if (now - since >= NO_CHECKS_MINUTES * 60_000) {
      events.push({ kind: "no-checks", minutes: NO_CHECKS_MINUTES });
      checksPending = false;
      checksAwaitedSince = undefined;
    } else {
      checksPending = true;
      checksAwaitedSince = since;
    }
  } else {
    checksAwaitedSince = undefined;
    checksPending = gateRunning.length > 0;
  }

  const next: PullRequestWatch = {
    ...watch,
    checksPending,
    toldFailed,
    toldPassed,
    owedChecks,
    approvalAnnounced,
    approvalHolds: capIds(holds),
  };
  if (checksAwaitedSince === undefined) delete next.checksAwaitedSince;
  else next.checksAwaitedSince = checksAwaitedSince;
  return { watch: next, events };
}

const BOT_LOGIN = /\[bot\]$/i;
const ACK_PHRASE = [
  String.raw`ack(?:nowledged)?`,
  String.raw`(?:(?:pr|pull request|review|request|comment)\s+)?received`,
  String.raw`(?:(?:pr|pull request|review|request|job|run)\s+)?(?:is\s+)?queued(?:\s+for\s+review)?`,
  String.raw`(?:(?:pr|pull request|review|request)\s+)?(?:is\s+)?(?:currently\s+)?in\s+progress`,
  String.raw`(?:currently\s+|now\s+)?processing(?:\s+(?:(?:this|the|your)\s+)?(?:pr|pull request|review|request|changes))?`,
  String.raw`(?:(?:pr|pull request|review|request)\s+)?(?:has\s+)?started`,
  String.raw`starting(?:\s+(?:(?:this|the|your)\s+)?(?:pr|pull request|review|request))?`,
  String.raw`(?:(?:i|we)\s+will|(?:i|we)['’]ll|will)\s+review(?:\s+(?:(?:this|the)\s+)?(?:pr|pull request|changes))?(?:\s+(?:shortly|soon))?`,
  String.raw`(?:i['’]m\s+|i\s+am\s+|we['’]re\s+|we\s+are\s+|currently\s+|now\s+)?reviewing(?:\s+(?:(?:this|the|your)\s+)?(?:pr|pull request|changes))?(?:\s+now)?`,
  String.raw`thanks?|thank\s+you`,
  String.raw`(?:(?:i['’]m|i\s+am|we['’]re|we\s+are)\s+)?(?:working\s+)?on\s+it`,
].join("|");
/** Emoji tokens without bare Emoji_Component digits, `#` or `*` (accepted only in keycap sequences). */
const EMOJI_TOKEN = String.raw`(?:[0-9#*]\ufe0f?\u20e3|[\u{1F1E6}-\u{1F1FF}]{2}|\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\u200d\ufe0f\u{E0020}-\u{E007F}])`;
/** Short machine replies that only say a bot saw the pull request. */
const ACKNOWLEDGEMENT = new RegExp(
  `^(?:(?:${EMOJI_TOKEN}|\\s)*|(?:${EMOJI_TOKEN}|[\\s*_~])*(?:${ACK_PHRASE})(?:${EMOJI_TOKEN}|[\\s.!…*_~])*)$`,
  "iu",
);

function isBot(comment: PrComment): boolean {
  return comment.author.bot === true || BOT_LOGIN.test(comment.author.login);
}

function isAcknowledgement(comment: PrComment): boolean {
  const body = comment.body.trim();
  return isBot(comment) && !body.includes("\n") && ACKNOWLEDGEMENT.test(body);
}

function remarkItem(comment: PrComment): RemarkItem {
  return {
    id: comment.id,
    kind: comment.kind,
    author: comment.author.login,
    snippet: truncateCodeUnits(
      truncateGraphemes(comment.body.replace(/\s+/g, " ").trim(), SNIPPET_GRAPHEMES),
      1_000,
    ),
    url: comment.url,
    ...(comment.path ? { path: comment.path } : {}),
    ...(comment.reviewState ? { reviewState: comment.reviewState } : {}),
  };
}

/** Comments and reviews newer than the watch's mark, minus the viewer's own and bot acks. */
function newRemarks(
  watch: PullRequestWatch,
  activity: PullRequestActivity,
  viewer: string,
): { items: RemarkItem[]; remarksThrough: string; remarkIds: string[] } {
  const all = new Map<string, PrComment>();
  for (const comment of activity.comments) all.set(comment.id, comment);
  for (const thread of activity.reviewThreads)
    for (const comment of thread.comments) all.set(comment.id, comment);
  const markParsed = Date.parse(watch.remarksThrough);
  const mark = Number.isFinite(markParsed) ? markParsed : watch.startedAt;
  const seen = new Set(watch.remarkIds);
  const fresh: { comment: PrComment; at: number }[] = [];
  for (const comment of all.values()) {
    const at = Date.parse(comment.createdAt);
    if (!Number.isFinite(at)) continue;
    if (at > mark || (at === mark && !seen.has(comment.id))) fresh.push({ comment, at });
  }
  if (!fresh.length)
    return { items: [], remarksThrough: watch.remarksThrough, remarkIds: watch.remarkIds };
  fresh.sort((a, b) => a.at - b.at);
  const newest = fresh[fresh.length - 1]!;
  const atNewest = fresh.filter((entry) => entry.at === newest.at).map((e) => e.comment.id);
  const reported = fresh
    .map((entry) => entry.comment)
    .filter(
      (comment) =>
        comment.author.login.toLowerCase() !== viewer.toLowerCase() &&
        !isAcknowledgement(comment) &&
        !(comment.kind === "review" && comment.reviewState === "commented" && !comment.body.trim()),
    );
  const moved = newest.at > mark;
  return {
    items: reported.slice(0, EVENT_ITEMS).map(remarkItem),
    remarksThrough: moved
      ? (isoTimestamp(newest.at) ?? watch.remarksThrough)
      : watch.remarksThrough,
    remarkIds: capIds(moved ? atNewest : [...watch.remarkIds, ...atNewest]),
  };
}

/**
 * One read of a watched pull request against its watch: the next watch state, the events to
 * tell the session, and whether the watch ends. Pure; every rule is table-tested.
 */
export function evaluateWatch(input: {
  watch: PullRequestWatch;
  detail: PullRequestDetail;
  activity: PullRequestActivity;
  /** Epoch milliseconds, the clock of `startedAt` and `checksAwaitedSince`. */
  now: number;
  /** This session merged or closed it itself (its tool call or its shell). */
  ownEnd?: boolean;
  /** The owner merged or closed it from the app: no session's own end. */
  ownerEnd?: boolean;
}): WatchEvaluation {
  const { detail, activity, now } = input;
  const firstRead = input.watch.baseline !== "done";
  let watch: PullRequestWatch = { ...input.watch, readFailures: 0 };
  delete watch.lastError;

  if (detail.state !== "open") {
    const end = detail.state;
    const endedAt = Date.parse(detail.mergedAt ?? detail.closedAt ?? "");
    // The first read of a watch may find an end that predates the watch: nothing to tell.
    const before = firstRead && Number.isFinite(endedAt) && endedAt < watch.startedAt;
    const told = !input.ownEnd && !before;
    // The owner's end wakes a session waiting for it; a checks watch just shows it and ends.
    const quiet = told && input.ownerEnd === true && watch.until === "checks";
    return {
      watch: { ...watch, baseline: "done", checksPending: false },
      events: told && !quiet ? [{ kind: end }] : [],
      end,
      ...(quiet ? { notice: [{ kind: end }] } : {}),
    };
  }

  if (watch.headSha !== null && detail.headSha && detail.headSha !== watch.headSha)
    watch = moveHead(watch, detail.headSha, now);
  else if (detail.headSha) watch = { ...watch, headSha: detail.headSha };

  const events: WatchEvent[] = [];
  const pendingAtStart =
    watch.checksPending ||
    detail.checkRuns.some((check) => running(check) || check.status === "action-required");
  // The first read records what already happened without waking; failed checks wake only
  // when checks were still running when the watch started.
  const silentChecks = firstRead && !pendingAtStart;
  const silentState = watch.baseline === "all";
  const checks = evaluateChecks(watch, detail, silentChecks, now);
  watch = checks.watch;
  events.push(...checks.events);

  if (detail.mergeability === "conflicting" && !watch.conflictTold) {
    if (!silentState) events.push({ kind: "conflicting" });
    watch = { ...watch, conflictTold: true };
  }
  if (detail.mergeState === "behind" && !watch.behindTold) {
    if (!silentState) events.push({ kind: "needs-rebase" });
    watch = { ...watch, behindTold: true };
  }
  const removal = detail.mergeQueueRemoval;
  if (removal && removal.id !== watch.mergeQueueRemovalId) {
    if (!silentState && !/^merged$/i.test(removal.reason.trim()))
      events.push({ kind: "merge-queue-removed", reason: clip(removal.reason, 500) });
    watch = { ...watch, mergeQueueRemovalId: removal.id };
  }

  const remarks = newRemarks(watch, activity, detail.viewer.login);
  watch = { ...watch, remarksThrough: remarks.remarksThrough, remarkIds: remarks.remarkIds };
  if (remarks.items.length) events.push({ kind: "remarks", items: remarks.items });

  // Consecutive comment-only wakes are counted when delivered (`deliveredWake`), not here:
  // several reads folded into one wake are one wake.
  return { watch: { ...watch, baseline: "done" }, events };
}

/**
 * Failures that say nothing about the pull request itself: rate limits, an offline machine or
 * a slow network, and a signed-out or missing `gh`. They never end a watch as unreadable.
 */
const PASSING_FAILURES: ReadonlySet<string> = new Set([
  "RATE_LIMITED",
  "NETWORK",
  "TIMEOUT",
  "UNAUTHENTICATED",
  "MISSING_CLI",
]);

/** A failed read of a watched pull request. Only failures about the pull request count. */
export function evaluateReadFailure(watch: PullRequestWatch, error: string): WatchEvaluation {
  const lastError = truncateCodeUnits(error, 2_000);
  if (PASSING_FAILURES.has(pullRequestErrorReason(error) ?? ""))
    return { watch: { ...watch, lastError }, events: [] };
  const readFailures = watch.readFailures + 1;
  const next = { ...watch, readFailures, lastError };
  if (readFailures < UNREADABLE_FAILURES) return { watch: next, events: [] };
  return {
    watch: next,
    events: [{ kind: "unreadable", detail: clip(error, 500) }],
    end: "unreadable",
  };
}

/** Folds new events into the ones still waiting: one list per kind, newest result last. */
export function mergeEvents(existing: readonly WatchEvent[], added: readonly WatchEvent[]) {
  const out = [...existing];
  for (const event of added) {
    if (event.kind === "checks-failed") {
      const index = out.findIndex((entry) => entry.kind === "checks-failed");
      const prior = out[index];
      if (prior?.kind === "checks-failed") {
        const byName = new Map([...prior.failed, ...event.failed].map((c) => [c.name, c]));
        out[index] = { kind: "checks-failed", failed: [...byName.values()].slice(0, EVENT_ITEMS) };
        continue;
      }
    } else if (event.kind === "remarks") {
      const index = out.findIndex((entry) => entry.kind === "remarks");
      const prior = out[index];
      if (prior?.kind === "remarks") {
        const byId = new Map([...prior.items, ...event.items].map((item) => [item.id, item]));
        out[index] = { kind: "remarks", items: [...byId.values()].slice(0, EVENT_ITEMS) };
        continue;
      }
    } else {
      // Every other kind states a current fact; the newer one replaces the older.
      const same = (entry: WatchEvent) =>
        entry.kind === event.kind &&
        (entry.kind !== "checks-passed" ||
          event.kind !== "checks-passed" ||
          entry.required === event.required);
      const index = out.findIndex(same);
      if (index >= 0) out.splice(index, 1);
    }
    out.push(event);
  }
  return out.slice(-PENDING_EVENTS);
}

/** Stable digest: a retried delivery of the same wake repeats its command id. */
export function wakeDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

/** Adds events to the watch's waiting wake. The digest covers the told state and the count of
 * delivered wakes, so a later wake with the same events still gets its own command id. */
export function withPending(watch: PullRequestWatch, events: readonly WatchEvent[]) {
  if (!events.length) return watch;
  const merged = mergeEvents(watch.pending?.events ?? [], events);
  const digest = wakeDigest({
    events: merged,
    startedAt: watch.startedAt,
    headSha: watch.headSha,
    toldFailed: watch.toldFailed,
    toldPassed: watch.toldPassed,
    remarksThrough: watch.remarksThrough,
    remarkIds: watch.remarkIds,
    commentWakes: watch.commentWakes,
    flags: [watch.conflictTold, watch.behindTold, watch.approvalAnnounced],
    mergeQueueRemovalId: watch.mergeQueueRemovalId,
    readFailures: watch.readFailures,
    delivered: watch.wakesDelivered ?? 0,
  });
  return { ...watch, pending: { events: merged, digest } };
}

const FAILING_KINDS = new Set<WatchEvent["kind"]>([
  "checks-failed",
  "checks-finished",
  "conflicting",
  "needs-rebase",
  "merge-queue-removed",
]);

export function wakeOutcome(events: readonly WatchEvent[]): PullRequestWakeNotification["outcome"] {
  if (events.some((event) => FAILING_KINDS.has(event.kind))) return "failed";
  if (events.length && events.every((e) => e.kind === "checks-passed" || e.kind === "merged"))
    return "completed";
  return "updated";
}
