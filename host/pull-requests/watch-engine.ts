import { rm } from "node:fs/promises";
import type { Block } from "../../src/features/sessions/model/session";
import type { SessionWakeSource } from "../../src/features/sessions/model/sessionWaitRules";
import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";
import {
  PULL_REQUEST_LIMITS,
  PrWatchMessageAuthorSchema,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestWakeNotification,
  type PullRequestWatch,
  type PullRequestWatchEndReason,
  type SessionPullRequestLink,
  type WatchEvent,
} from "../../src/shared/model/host-contracts/pull-requests";
import { failureFields } from "../diagnostics/failure-fields";
import { createLogger } from "../diagnostics/logger";
import type { HostEngine } from "../engine";
import type { SessionPullRequestDecoration } from "../sessions/session-waits";
import type { StoredPullRequestLink } from "./pull-request-storage";
import type { PullRequestService } from "./pull-request-service";
import {
  deliveredWake,
  evaluateReadFailure,
  evaluateWatch,
  pendingEnd,
  reopenWatch,
  wakeDigest,
  wakeOutcome,
  watchHolds,
  withPending,
  type WatchEvaluation,
} from "./watch-evaluate";
import { watchAgentText, wakeSummary } from "./watch-text";

const log = createLogger("host.pull-requests.watch");

/** Held wakes go out within this long after their session stops running. */
export const WATCH_DELIVERY_MS = 30_000;
const EMPTY = new Map<string, SessionPullRequestDecoration>();

export type WatchSessionState = {
  status: string;
  archived: boolean;
  /** A delegated child session; it reports to its parent and cannot watch. */
  delegated: boolean;
};

export type PullRequestWatchEngineOptions = {
  service: PullRequestService;
  engine: Pick<HostEngine, "command" | "withMessageAuthor">;
  sessions: {
    /** Undefined when this Host does not hold the session (deleted). */
    state(sessionId: string): Promise<WatchSessionState | undefined>;
    /** Whether the session's last run merged or closed this pull request with `gh pr`. */
    ranOwnEnd?(sessionId: string, ref: PullRequestRef): Promise<boolean>;
  };
  /** The old watch file; removed once at start (running watches are not carried over). */
  legacyFile?: string;
  /** Wall clock of persisted watch times. */
  now?: () => number;
  deliveryMs?: number;
};

const GH_END = /\bgh\s+pr\s+(?:merge|close)\b([^\n;&|]*)/g;

/**
 * Whether the run after the newest user message ran `gh pr merge|close` on this pull request
 * (or on the branch's, with no number). Used to keep an agent's own merge from waking it.
 */
export function ranOwnEndIn(
  blocks: readonly Pick<Block, "role" | "text" | "tool">[],
  number: number,
): boolean {
  let start = 0;
  for (let index = blocks.length - 1; index >= 0; index -= 1)
    if (blocks[index]!.role === "user") {
      start = index;
      break;
    }
  for (const block of blocks.slice(start)) {
    if (block.role !== "tool") continue;
    const text = [block.tool?.title, block.text].filter(Boolean).join("\n").slice(0, 20_000);
    for (const match of text.matchAll(GH_END)) {
      const named = /(?:\/pull\/|#|\s)(\d+)\b/.exec(match[1] ?? "");
      if (!named || Number(named[1]) === number) return true;
    }
  }
  return false;
}

/** One pull request's entry of a wake author, or of a notice without a wake. */
function notificationOf(
  link: StoredPullRequestLink,
  watch: PullRequestWatch,
  events: readonly WatchEvent[],
  stopped: PullRequestWatchEndReason | undefined,
): PullRequestWakeNotification {
  return {
    version: 1,
    linkId: link.id,
    ref: link.ref,
    url: link.url,
    outcome: wakeOutcome(events),
    summary: wakeSummary(link.ref.number, events, stopped),
    ...(watch.headSha ? { headSha: watch.headSha } : {}),
    events: events.slice(-20),
    ...(stopped ? { stopped } : {}),
  };
}

/**
 * Row decorations per session of one project's links, newest link first. Only released row
 * fields; clients read the summaries from `pullRequests.links`.
 */
export function sessionDecorations(
  links: readonly SessionPullRequestLink[],
): Map<string, SessionPullRequestDecoration> {
  const bySession = new Map<string, SessionPullRequestLink[]>();
  const newestFirst = [...links].sort(
    (a, b) => b.linkedAt - a.linkedAt || a.id.localeCompare(b.id),
  );
  for (const link of newestFirst) {
    const list = bySession.get(link.sessionId);
    if (list) list.push(link);
    else bySession.set(link.sessionId, [link]);
  }
  const result = new Map<string, SessionPullRequestDecoration>();
  for (const [sessionId, list] of bySession) {
    const wakeSources: SessionWakeSource[] = [];
    for (const link of list)
      if (link.watch && watchHolds(link.watch))
        wakeSources.push({
          kind: "pull-request",
          label: `${link.ref.repo}#${link.ref.number}`,
          since: link.watch.startedAt,
        });
    const newest = list[0]!;
    result.set(sessionId, {
      wakeSources: wakeSources.slice(0, 10),
      linked: { repo: newest.ref.repo, number: newest.ref.number, url: newest.url },
    });
  }
  return result;
}

/**
 * Turns each poll of a watched pull request into wakes for the watching session. Evaluation
 * is pure (`watch-evaluate.ts`); this class stores the result, holds wakes while the session
 * runs, sends one combined message per session once it is idle, posts notices to the
 * refresh stream, and keeps the session list's view of links and watches.
 */
export class PullRequestWatchEngine {
  /** A watch started, ended or changed whether it holds its session; session lists re-read. */
  onChange?: () => void;
  private readonly service: PullRequestService;
  private readonly options: PullRequestWatchEngineOptions;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private closing = false;
  private readonly index = new Map<string, Map<string, SessionPullRequestDecoration>>();
  private readonly indexKeys = new Map<string, string>();
  private readonly dirty = new Set<string>();
  private indexing: Promise<void> | undefined;

  constructor(options: PullRequestWatchEngineOptions) {
    this.options = options;
    this.service = options.service;
    // oxlint-disable-next-line no-restricted-properties -- timestamp: persisted watch times
    this.now = options.now ?? (() => Date.now());
    this.service.onSwept = (ref, detail, activity) => this.swept(ref, detail, activity);
    this.service.onSweepFailed = (ref, error) => this.failed(ref, error);
    this.service.onReopen = (ref) => this.reopen(ref);
    this.service.canWatch = (sessionId) => this.assertCanWatch(sessionId);
    const previous = this.service.onRefresh;
    this.service.onRefresh = (projectId) => {
      previous?.(projectId);
      this.invalidate(projectId);
    };
  }

  start(): void {
    if (this.timer || this.closing) return;
    if (this.options.legacyFile)
      void rm(this.options.legacyFile, { force: true }).catch((error: unknown) =>
        log.warn("The old pull request watch file could not be removed", failureFields(error)),
      );
    void this.service.links
      .list()
      .then((links) => {
        for (const projectId of new Set(links.map((link) => link.projectId)))
          this.invalidate(projectId);
      })
      .catch((error: unknown) => log.warn("Watch index load failed", failureFields(error)));
    this.timer = setInterval(() => {
      void this.deliverAll().catch((error: unknown) =>
        log.warn("Pull request wake delivery failed", failureFields(error)),
      );
    }, this.options.deliveryMs ?? WATCH_DELIVERY_MS);
    this.timer.unref?.();
  }

  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.queue.catch(() => undefined);
    await this.indexing?.catch(() => undefined);
  }

  // --- Session list -----------------------------------------------------------------------

  /** Links and holding watches per session of one project; refreshed in the background. */
  sessionPullRequests(projectId: string): ReadonlyMap<string, SessionPullRequestDecoration> {
    const known = this.index.get(projectId);
    if (!known && !this.indexKeys.has(projectId)) this.invalidate(projectId);
    return known ?? EMPTY;
  }

  /** Waits for pending index rebuilds (tests and shutdown). */
  async indexed(): Promise<void> {
    while (this.indexing) await this.indexing;
  }

  private invalidate(projectId: string): void {
    this.dirty.add(projectId);
    this.indexing ??= this.rebuild().finally(() => {
      this.indexing = undefined;
    });
  }

  private async rebuild(): Promise<void> {
    // Yield once so a burst of refresh changes rebuilds each project once.
    await Promise.resolve();
    while (this.dirty.size) {
      const projectId = this.dirty.values().next().value!;
      this.dirty.delete(projectId);
      try {
        const { links } = await this.service.listLinks(projectId);
        const decorations = sessionDecorations(links);
        const key = JSON.stringify([...decorations]);
        if (this.indexKeys.get(projectId) === key) continue;
        const first = !this.indexKeys.has(projectId);
        this.indexKeys.set(projectId, key);
        if (decorations.size) this.index.set(projectId, decorations);
        else this.index.delete(projectId);
        if (!first || decorations.size) this.onChange?.();
      } catch (error) {
        log.warn("Pull request session index failed", failureFields(error));
      }
    }
  }

  // --- Watch requests ---------------------------------------------------------------------

  /** Refuses sessions that cannot be woken: not hosted here, or delegated children. */
  async assertCanWatch(sessionId: string): Promise<void> {
    const state = await this.options.sessions.state(sessionId);
    if (!state)
      throw new Error(
        "This session is not hosted by this Host, so a pull request watch could not wake it. Use a session hosted here.",
      );
    if (state.delegated)
      throw new Error(
        "This session works for a parent session and cannot watch pull requests. Report the pull request URL to your parent instead.",
      );
  }

  // --- Sweep hooks ------------------------------------------------------------------------

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async watching(ref: PullRequestRef): Promise<StoredPullRequestLink[]> {
    return (await this.service.links.list({ ref })).filter(
      (link) => link.watch && !pendingEnd(link.watch),
    );
  }

  swept(ref: PullRequestRef, detail: PullRequestDetail, activity: PullRequestActivity) {
    return this.serial(async () => {
      const sessions = new Set<string>();
      for (const link of await this.watching(ref)) {
        // Own means this session's own end; another session's merge wakes, and the owner's
        // wakes `until: "merged"` watches while `checks` ones end with a notice.
        const endedBy =
          detail.state === "open" ? undefined : this.service.endedBy(ref, link.sessionId);
        const ownEnd =
          endedBy === "session" ||
          (detail.state !== "open" &&
            (await this.ownEndInSession(link.sessionId, ref).catch(() => false)));
        const ownerEnd = !ownEnd && endedBy === "owner";
        const now = this.now();
        if (
          await this.apply(link, (watch) =>
            evaluateWatch({ watch, detail, activity, now, ownEnd, ownerEnd }),
          )
        )
          sessions.add(link.sessionId);
      }
      for (const sessionId of sessions) await this.deliverNow(sessionId);
    });
  }

  failed(ref: PullRequestRef, error: string) {
    return this.serial(async () => {
      const sessions = new Set<string>();
      for (const link of await this.watching(ref))
        if (await this.apply(link, (watch) => evaluateReadFailure(watch, error)))
          sessions.add(link.sessionId);
      for (const sessionId of sessions) await this.deliverNow(sessionId);
    });
  }

  reopen(ref: PullRequestRef) {
    return this.serial(async () => {
      const now = this.now();
      for (const link of await this.watching(ref))
        await this.apply(link, (w) => ({
          watch: reopenWatch(w, now),
          events: [],
        }));
    });
  }

  private async ownEndInSession(sessionId: string, ref: PullRequestRef): Promise<boolean> {
    return (await this.options.sessions.ranOwnEnd?.(sessionId, ref)) ?? false;
  }

  /**
   * Ends what a session can no longer receive: a deleted session drops its links, an archived
   * one ends its watches silently, and a delegated child (which reports to its parent) has its
   * watches stopped. Returns whether the session can be woken.
   */
  private async wakeable(sessionId: string): Promise<WatchSessionState | undefined> {
    const state = await this.options.sessions.state(sessionId);
    if (!state) {
      await this.service.sessionDeleted(sessionId);
      return undefined;
    }
    if (state.archived) {
      await this.service.sessionArchived(sessionId);
      return undefined;
    }
    if (state.delegated) {
      for (const link of await this.service.links.list({ sessionId })) {
        if (!link.watch) continue;
        await this.service.links.endWatch(link.id, "stopped");
        this.service.changed(link.ref, [link.projectId], "watch", ["links"]);
      }
      return undefined;
    }
    return state;
  }

  /** Stores one evaluation of a link's watch. Returns whether a wake now waits. */
  private async apply(
    link: StoredPullRequestLink,
    evaluate: (watch: PullRequestWatch) => WatchEvaluation,
  ): Promise<boolean> {
    if (!(await this.wakeable(link.sessionId))) return false;
    let result: WatchEvaluation | undefined;
    let before: PullRequestWatch | undefined;
    const next = await this.service.links.updateWatch(link.id, (watch) => {
      before = watch;
      result = evaluate(watch);
      return withPending(result.watch, result.events);
    });
    if (!next?.watch || !result || !before) return false;
    if (result.end && !result.events.length) {
      await this.service.links.endWatch(link.id, result.end);
      // A quiet end the session should still see: a notice on the stream, no agent turn.
      if (result.notice?.length)
        this.service.notice(
          link.projectId,
          notificationOf(link, next.watch, result.notice, result.end),
          link.sessionId,
        );
      this.service.changed(link.ref, [link.projectId], "watch", ["links"]);
      return false;
    }
    if (
      result.events.length ||
      watchHolds(before) !== watchHolds(next.watch) ||
      before.lastError !== next.watch.lastError
    )
      this.service.changed(link.ref, [link.projectId], "watch", ["links"]);
    return !!next.watch.pending;
  }

  // --- Delivery ---------------------------------------------------------------------------

  /** Sends every held wake whose session is idle now. */
  deliverAll(): Promise<void> {
    return this.serial(async () => {
      const links = await this.service.links.list();
      const sessions = new Set(
        links.filter((link) => link.watch?.pending).map((link) => link.sessionId),
      );
      for (const sessionId of sessions) {
        if (this.closing) return;
        await this.deliverNow(sessionId);
      }
    });
  }

  /** Sends one session's held wakes as one message, unless the session is running. */
  deliver(sessionId: string): Promise<void> {
    return this.serial(() => this.deliverNow(sessionId));
  }

  private async deliverNow(sessionId: string): Promise<void> {
    // A wake for a session that is gone, archived or delegated ends quietly instead of
    // retrying every 30 s forever.
    const state = await this.wakeable(sessionId);
    if (!state || state.status === "running") return;
    const links = (await this.service.links.list({ sessionId }))
      .filter((link) => link.watch?.pending)
      // A total order: a retried wake must repeat its digest and command id.
      .sort(
        (a, b) =>
          a.linkedAt - b.linkedAt ||
          a.ref.repo.localeCompare(b.ref.repo) ||
          a.ref.number - b.ref.number ||
          a.id.localeCompare(b.id),
      )
      .slice(0, PULL_REQUEST_LIMITS.perMessage);
    if (!links.length) return;
    const sent = links.map((link) => {
      const watch = link.watch!;
      const pending = watch.pending!;
      const stopped = pendingEnd(watch);
      const notification = notificationOf(link, watch, pending.events, stopped);
      return { link, digest: pending.digest, stopped, notification };
    });
    const text = watchAgentText(
      sent.map(({ link, notification, stopped }) => ({
        linkId: link.id,
        number: link.ref.number,
        url: link.url,
        ...(notification.headSha ? { headSha: notification.headSha } : {}),
        events: notification.events,
        ...(stopped ? { stopped } : {}),
      })),
    );
    const digest = wakeDigest(sent.map((entry) => `${entry.link.id}:${entry.digest}`));
    const author = this.author(
      sent[0]!.link.id,
      sent.map((entry) => entry.notification),
    );
    try {
      await this.options.engine.withMessageAuthor(author, () =>
        this.options.engine.command({
          type: "send",
          commandId: `pr-watch:${sessionId}:${digest}`,
          sessionId,
          text,
        }),
      );
    } catch (error) {
      const message = truncateCodeUnits(
        error instanceof Error ? error.message : String(error),
        2_000,
      );
      for (const { link } of sent)
        await this.service.links.updateWatch(link.id, (watch) => ({
          ...watch,
          lastError: message,
        }));
      log.warn("Pull request wake was not delivered", failureFields(error));
      return;
    }
    for (const { link, digest: sentDigest, stopped, notification } of sent) {
      await this.service.links.updateWatch(link.id, (watch) =>
        watch.pending?.digest === sentDigest ? deliveredWake(watch) : watch,
      );
      if (stopped) await this.service.links.endWatch(link.id, stopped);
      this.service.notice(link.projectId, notification, sessionId);
      this.service.changed(link.ref, [link.projectId], "watch", ["links"]);
    }
  }

  /**
   * The wake's author. Its `pullRequests` part lives only on the transcript block (open JSON);
   * one that fails its schema is sent without the structured part.
   */
  private author(linkId: string, pullRequests: PullRequestWakeNotification[]) {
    const author = {
      kind: "automation" as const,
      id: linkId,
      name: "PR watch",
      reason: "pr-watch",
      pullRequests,
    };
    if (PrWatchMessageAuthorSchema.safeParse(author).success) return author;
    log.warn("Pull request wake author is invalid; sending it without pull request details");
    return { kind: "automation" as const, id: linkId, name: "PR watch", reason: "pr-watch" };
  }
}
