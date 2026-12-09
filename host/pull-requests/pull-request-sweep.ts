import type {
  PullRequestActivity,
  PullRequestDetail,
  PullRequestRef,
  PullRequestSnapshot,
} from "../../src/shared/model/host-contracts/pull-requests";
import type { PullRequestFingerprint, PullRequestProvider, RefError } from "./provider";
import { pullRequestKey } from "./pull-request-ref";
import type { StoredPullRequestLink } from "./pull-request-storage";
import type { RefreshPart } from "./refresh-ring";

export const SWEEP_TICK_MS = 30_000;
/** Any client read keeps a pull request in the poll this long. */
export const OBSERVED_LEASE_MS = 2 * 60_000;
/** A watch waiting for checks, or a pull request a client shows. */
export const ACTIVE_CADENCE_MS = 30_000;
export const WATCHED_QUIET_CADENCE_MS = 2 * 60_000;
export const LINKED_CADENCE_MS = 5 * 60_000;
/** Fingerprints miss review-thread edits, so watched pull requests reread activity this often. */
export const WATCHED_ACTIVITY_MS = 30 * 60_000;
/** A tick fires a little late; without slack a 30 s cadence would slip to 60 s. */
const CADENCE_SLACK_MS = 5_000;

type State = PullRequestSnapshot["state"];

/** How the sweep reads, reports and evaluates; the service supplies them. */
export type SweepPorts = {
  fingerprints: PullRequestProvider["fingerprints"];
  /** Every stored link; watched and linked pull requests come from here. */
  links(): Promise<StoredPullRequestLink[]>;
  /**
   * `fresh` reads GitHub; otherwise the cached value answers, expired or not, and GitHub only
   * when nothing is cached. Undefined when the read failed.
   */
  detail(ref: PullRequestRef, fresh: boolean): Promise<PullRequestDetail | undefined>;
  activity(ref: PullRequestRef, fresh: boolean): Promise<PullRequestActivity | undefined>;
  changed(ref: PullRequestRef, projects: ReadonlySet<string>, parts: RefreshPart[]): void;
  state(ref: PullRequestRef, state: State): Promise<void>;
  /** A watched pull request was read; the watch engine evaluates it. */
  swept(
    ref: PullRequestRef,
    detail: PullRequestDetail,
    activity: PullRequestActivity,
  ): Promise<void>;
  /** A watched pull request could not be read; `error` is a `PULL_REQUEST_<REASON>:` message. */
  failed(ref: PullRequestRef, error: string): Promise<void>;
  /** Monotonic milliseconds. */
  clock(): number;
  warn(message: string, error: unknown): void;
};

type Entry = {
  ref: PullRequestRef;
  /** Project id → monotonic time its last client read stops counting. */
  observers: Map<string, number>;
  /** Projects of links and live observers, refreshed every tick. */
  projects: Set<string>;
  sweptAt: number;
  activityAt: number;
  status?: string;
  remarks?: string;
  headSha?: string;
  state?: State;
};

type Role = { ref: PullRequestRef; projects: Set<string>; watched: boolean; pending: boolean };

/**
 * One poll for every pull request someone cares about: watched, linked to a session, or shown
 * by a client in the last two minutes. Each tick fingerprints the due ones in one batch and
 * rereads only what changed: detail and checks for a new `status`, activity for new
 * `remarks`. Merged and closed pull requests leave the poll.
 */
export class PullRequestSweep {
  private readonly entries = new Map<string, Entry>();
  private running: Promise<void> | undefined;

  constructor(private readonly ports: SweepPorts) {}

  /** A client read: keeps the pull request in the poll for two minutes, for this project. */
  observe(projectId: string, ref: PullRequestRef): void {
    const entry = this.entry(ref);
    entry.observers.set(projectId, this.ports.clock() + OBSERVED_LEASE_MS);
    entry.projects.add(projectId);
  }

  /** Projects whose stream hears about this pull request. */
  projectsOf(ref: PullRequestRef): ReadonlySet<string> {
    return this.entries.get(pullRequestKey(ref))?.projects ?? new Set();
  }

  /** A state learned outside the poll, so a merged pull request stops being polled. */
  noteState(ref: PullRequestRef, state: State): void {
    const entry = this.entries.get(pullRequestKey(ref));
    if (entry) entry.state = state;
  }

  /** Runs one tick; a tick already running is joined instead of overlapped. */
  tick(): Promise<void> {
    this.running ??= this.sweep().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Waits for a running tick (shutdown). */
  async idle(): Promise<void> {
    await this.running?.catch(() => undefined);
  }

  private entry(ref: PullRequestRef): Entry {
    const key = pullRequestKey(ref);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        ref,
        observers: new Map(),
        projects: new Set(),
        sweptAt: -Infinity,
        activityAt: -Infinity,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private async sweep(): Promise<void> {
    const now = this.ports.clock();
    const roles = new Map<string, Role>();
    for (const link of await this.ports.links()) {
      const key = pullRequestKey(link.ref);
      let role = roles.get(key);
      if (!role) {
        role = { ref: link.ref, projects: new Set(), watched: false, pending: false };
        roles.set(key, role);
      }
      role.projects.add(link.projectId);
      if (link.watch) {
        role.watched = true;
        role.pending ||= link.watch.checksPending || link.watch.baseline !== "done";
      }
    }
    for (const role of roles.values()) this.entry(role.ref).projects = new Set(role.projects);
    const due: { entry: Entry; role?: Role }[] = [];
    for (const [key, entry] of this.entries) {
      const role = roles.get(key);
      if (!role) entry.projects.clear();
      for (const [projectId, until] of entry.observers) {
        if (until <= now) entry.observers.delete(projectId);
        else entry.projects.add(projectId);
      }
      const observed = entry.observers.size > 0;
      if (!role && !observed) {
        this.entries.delete(key);
        continue;
      }
      if (entry.state === "merged" || entry.state === "closed") continue;
      const cadence =
        role?.pending || observed
          ? ACTIVE_CADENCE_MS
          : role?.watched
            ? WATCHED_QUIET_CADENCE_MS
            : LINKED_CADENCE_MS;
      if (now - entry.sweptAt >= cadence - CADENCE_SLACK_MS) due.push({ entry, role });
    }
    if (!due.length) return;
    let prints: (PullRequestFingerprint | RefError)[];
    try {
      prints = await this.ports.fingerprints(
        due.map(({ entry }) => entry.ref),
        { mode: "background" },
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      for (const { entry, role } of due) {
        entry.sweptAt = now;
        if (role?.watched) await this.report(() => this.ports.failed(entry.ref, text));
      }
      return;
    }
    for (const [index, { entry, role }] of due.entries()) {
      const print = prints[index];
      entry.sweptAt = now;
      if (!print) continue;
      await this.report(() => this.process(entry, print, role, now));
    }
  }

  private async process(
    entry: Entry,
    print: PullRequestFingerprint | RefError,
    role: Role | undefined,
    now: number,
  ): Promise<void> {
    if ("error" in print) {
      if (role?.watched) await this.ports.failed(entry.ref, print.error);
      return;
    }
    const first = entry.status === undefined;
    const statusChanged = !first && print.status !== entry.status;
    const remarksChanged = !first && print.remarks !== entry.remarks;
    const headMoved = !first && print.headSha !== entry.headSha;
    entry.status = print.status;
    entry.remarks = print.remarks;
    entry.headSha = print.headSha;
    const stateChanged = entry.state !== print.state;
    entry.state = print.state;
    if (stateChanged) await this.ports.state(entry.ref, print.state);
    const watched = role?.watched === true;
    let detail: PullRequestDetail | undefined;
    let activity: PullRequestActivity | undefined;
    if (statusChanged || (first && watched))
      detail = await this.ports.detail(entry.ref, statusChanged);
    const activityDue = watched && now - entry.activityAt >= WATCHED_ACTIVITY_MS;
    if (remarksChanged || activityDue) {
      activity = await this.ports.activity(entry.ref, true);
      if (activity) entry.activityAt = now;
    }
    const parts: RefreshPart[] = [];
    if (statusChanged) parts.push("snapshot", "detail", "checks");
    if (headMoved) parts.push("diff", "filesViewed");
    if (remarksChanged) parts.push("activity");
    if (parts.length) this.ports.changed(entry.ref, entry.projects, parts);
    if (!watched) return;
    detail ??= await this.ports.detail(entry.ref, false);
    activity ??= await this.ports.activity(entry.ref, false);
    if (detail && activity) await this.ports.swept(entry.ref, detail, activity);
  }

  private async report(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.ports.warn("Pull request sweep step failed", error);
    }
  }
}
