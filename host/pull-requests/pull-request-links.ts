import { randomUUID } from "node:crypto";
import {
  pullRequestError,
  type PullRequestRef,
  type PullRequestSnapshot,
  type PullRequestWatch,
  type PullRequestWatchEndReason,
  type SessionPullRequestLink,
} from "../../src/shared/model/host-contracts/pull-requests";
import {
  forgetArchivePullRequest,
  recordArchivePullRequest,
} from "../settings-defaults/pull-request-links";
import type { HostStore } from "../store";
import { isPullRequestRef, pullRequestUrl } from "./pull-request-ref";
import type { LinkFilter, PullRequestStorage, StoredPullRequestLink } from "./pull-request-storage";

export const MAX_WATCHING_LINKS_PER_SESSION = 10;

export type PullRequestLinkSource = SessionPullRequestLink["source"];
type ArchiveState = "OPEN" | "CLOSED" | "MERGED";

/** `session_archive_pr_links`, which auto-archive reads to find sessions with a merged PR. */
export type ArchiveLinkPort = {
  record(sessionId: string, url: string, state: ArchiveState): Promise<void>;
  forget(sessionId: string, url: string): Promise<void>;
};

export function hostArchiveLinks(store: HostStore): ArchiveLinkPort {
  return {
    record: (sessionId, url, state) => recordArchivePullRequest(store, sessionId, url, state),
    forget: (sessionId, url) => forgetArchivePullRequest(store, sessionId, url),
  };
}

/** A stronger source wins when a pull request is linked again: created > user > agent. */
const SOURCE_RANK: Record<PullRequestLinkSource, number> = { agent: 0, user: 1, created: 2 };

const archiveState = (state: PullRequestSnapshot["state"]): ArchiveState =>
  state === "merged" ? "MERGED" : state === "closed" ? "CLOSED" : "OPEN";

export type PullRequestLinksOptions = {
  storage: Pick<
    PullRequestStorage,
    "writeScope" | "links" | "link" | "linkFor" | "watchingCount" | "putLink" | "deleteLink"
  >;
  archive: ArchiveLinkPort;
  now?: () => number;
  newId?: () => string;
};

/**
 * Pull requests linked to sessions, by the user, an agent or the session that created them,
 * with each link's watch state. One link per session and pull request; at most 10 watch.
 * Every link with a known state feeds `session_archive_pr_links`; an explicit removal forgets
 * it, an ended watch keeps it.
 */
export class PullRequestLinks {
  private readonly storage: PullRequestLinksOptions["storage"];
  private readonly archive: ArchiveLinkPort;
  private readonly now: () => number;
  private readonly newId: () => string;
  /** Last archive state recorded per `sessionId url`, so repeated reads write nothing. */
  private readonly recorded = new Map<string, ArchiveState>();

  constructor(options: PullRequestLinksOptions) {
    this.storage = options.storage;
    this.archive = options.archive;
    // oxlint-disable-next-line no-restricted-properties -- timestamp: persisted link times
    this.now = options.now ?? (() => Date.now());
    this.newId = options.newId ?? (() => randomUUID());
  }

  list(filter: LinkFilter = {}): Promise<StoredPullRequestLink[]> {
    return this.storage.links(filter);
  }

  get(linkId: string): Promise<StoredPullRequestLink | undefined> {
    return this.storage.link(linkId);
  }

  find(sessionId: string, ref: PullRequestRef): Promise<StoredPullRequestLink | undefined> {
    return this.storage.linkFor(sessionId, ref);
  }

  /** Links a pull request, or returns the existing link with the stronger source kept. */
  async add(input: {
    sessionId: string;
    projectId: string;
    ref: PullRequestRef;
    source: PullRequestLinkSource;
    /** The state when the caller already read the pull request. */
    state?: PullRequestSnapshot["state"];
  }): Promise<{ link: StoredPullRequestLink; created: boolean }> {
    if (!isPullRequestRef(input.ref))
      throw pullRequestError("UNSUPPORTED", "Only github.com pull requests can be linked.");
    const result = await this.storage.writeScope(async () => {
      const existing = await this.storage.linkFor(input.sessionId, input.ref);
      if (existing) {
        if (SOURCE_RANK[input.source] <= SOURCE_RANK[existing.source])
          return { link: existing, created: false };
        const upgraded = { ...existing, source: input.source };
        await this.storage.putLink(upgraded);
        return { link: upgraded, created: false };
      }
      const link: StoredPullRequestLink = {
        id: this.newId(),
        sessionId: input.sessionId,
        projectId: input.projectId,
        ref: input.ref,
        url: pullRequestUrl(input.ref),
        source: input.source,
        linkedAt: this.now(),
      };
      await this.storage.putLink(link);
      return { link, created: true };
    });
    if (input.state) await this.recordLink(result.link, input.state);
    return result;
  }

  /** Explicit unlink: the link, its watch and its archive evidence go. */
  async remove(linkId: string): Promise<StoredPullRequestLink | undefined> {
    const link = await this.storage.writeScope(async () => {
      const found = await this.storage.link(linkId);
      if (found) await this.storage.deleteLink(linkId);
      return found;
    });
    if (link) await this.forgetLink(link);
    return link;
  }

  /** Session deletion. Returns the removed links. */
  async removeSession(sessionId: string): Promise<StoredPullRequestLink[]> {
    const links = await this.storage.writeScope(async () => {
      const found = await this.storage.links({ sessionId });
      for (const link of found) await this.storage.deleteLink(link.id);
      return found;
    });
    for (const link of links) await this.forgetLink(link);
    return links;
  }

  /**
   * Starts (or restarts) a watch. Refuses an eleventh watching link in one session; a link
   * that already watches keeps its place.
   */
  async startWatch(linkId: string, watch: PullRequestWatch): Promise<StoredPullRequestLink> {
    return this.storage.writeScope(async () => {
      const link = await this.required(linkId);
      if (
        !link.watch &&
        (await this.storage.watchingCount(link.sessionId)) >= MAX_WATCHING_LINKS_PER_SESSION
      )
        throw pullRequestError(
          "FAILED",
          `This session already watches ${MAX_WATCHING_LINKS_PER_SESSION} pull requests. Stop watching one first.`,
        );
      const next: StoredPullRequestLink = { ...link, watch };
      delete next.endedWatch;
      await this.storage.putLink(next);
      return next;
    });
  }

  /**
   * Replaces a running watch's state with `update(current)`. Does nothing when the watch
   * ended meanwhile, so an evaluation that raced a stop cannot restart it.
   */
  async updateWatch(
    linkId: string,
    update: (watch: PullRequestWatch) => PullRequestWatch,
  ): Promise<StoredPullRequestLink | undefined> {
    return this.storage.writeScope(async () => {
      const link = await this.storage.link(linkId);
      if (!link?.watch) return undefined;
      const next = { ...link, watch: update(link.watch) };
      await this.storage.putLink(next);
      return next;
    });
  }

  /** Ends a watch and keeps the link; the archive evidence stays. */
  async endWatch(
    linkId: string,
    reason: PullRequestWatchEndReason,
  ): Promise<StoredPullRequestLink | undefined> {
    return this.storage.writeScope(async () => {
      const link = await this.storage.link(linkId);
      if (!link?.watch) return link;
      const next: StoredPullRequestLink = { ...link, endedWatch: { reason, endedAt: this.now() } };
      delete next.watch;
      await this.storage.putLink(next);
      return next;
    });
  }

  /** Feeds an observed state of a pull request to the archive evidence of every link to it. */
  async recordState(ref: PullRequestRef, state: PullRequestSnapshot["state"]): Promise<void> {
    for (const link of await this.storage.links({ ref })) await this.recordLink(link, state);
  }

  private async required(linkId: string): Promise<StoredPullRequestLink> {
    const link = await this.storage.link(linkId);
    if (!link) throw pullRequestError("NOT_FOUND", "This pull request link no longer exists.");
    return link;
  }

  private async recordLink(
    link: StoredPullRequestLink,
    state: PullRequestSnapshot["state"],
  ): Promise<void> {
    const key = `${link.sessionId} ${link.url}`;
    const value = archiveState(state);
    if (this.recorded.get(key) === value) return;
    await this.archive.record(link.sessionId, link.url, value);
    this.recorded.set(key, value);
  }

  private async forgetLink(link: StoredPullRequestLink): Promise<void> {
    this.recorded.delete(`${link.sessionId} ${link.url}`);
    await this.archive.forget(link.sessionId, link.url);
  }
}
