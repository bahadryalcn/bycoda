import type { QueryClient } from "@tanstack/react-query";
import {
  acquireRemoteHostRuntime,
  bindMachineEnvironment,
} from "../../connections/public/remoteMachineChannel";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import {
  PULL_REQUEST_LIMITS,
  PullRequestRefreshSnapshotSchema,
  type PullRequestRef,
  type PullRequestRefreshSnapshot,
  type PullRequestSnapshot,
  type PullRequestsResult,
} from "../../../shared/model/host-contracts/pull-requests";
import {
  pullRequestHostRoute,
  pullRequestRefKey,
  pullRequestRequest,
  type PullRequestHostRoute,
} from "./pullRequestClient";
import {
  clearSessionLinksRefusals,
  isSessionLinksQueryRefused,
  pullRequestKeys,
  REVIEW_DRAFT_SAVE_KEY,
  type PullRequestQueryPart,
} from "./pullRequestQueries";

export type RefreshChange = PullRequestRefreshSnapshot["changes"][number];
export type RefreshNotice = PullRequestRefreshSnapshot["notices"][number];
type RefreshPart = RefreshChange["parts"][number];

/** How far one project's stream has been read. */
export type RefreshCursor = { streamId: string; seq: number };
export type RefreshPlan = {
  cursor: RefreshCursor;
  /** Every cached read of the project may be old: a Host restart or a dropped change. */
  invalidateAll: boolean;
  changes: RefreshChange[];
  /** Wake notices that arrived since the cursor; none on the first read of a stream. */
  notices: RefreshNotice[];
};

/**
 * What one stream snapshot means for the reads cached at `cursor`. Changes and notices share
 * one sequence, so a sequence number missing from both lists was dropped from the ring.
 */
export function planRefresh(
  cursor: RefreshCursor | undefined,
  snapshot: PullRequestRefreshSnapshot,
): RefreshPlan {
  const next = { streamId: snapshot.streamId, seq: snapshot.revision };
  if (!cursor) return { cursor: next, invalidateAll: false, changes: [], notices: [] };
  if (cursor.streamId !== snapshot.streamId)
    // The Host restarted: every notice of the new ring is newer than anything seen before.
    return { cursor: next, invalidateAll: true, changes: [], notices: [...snapshot.notices] };
  if (snapshot.revision === cursor.seq)
    return { cursor, invalidateAll: false, changes: [], notices: [] };
  if (snapshot.revision < cursor.seq)
    return { cursor: next, invalidateAll: true, changes: [], notices: [] };
  const after = <T extends { seq: number }>(rows: readonly T[]) =>
    rows.filter((row) => row.seq > cursor.seq && row.seq <= snapshot.revision);
  const changes = after(snapshot.changes);
  const notices = after(snapshot.notices);
  const covered = new Set([...changes, ...notices].map((row) => row.seq)).size;
  const gap = covered < snapshot.revision - cursor.seq;
  return { cursor: next, invalidateAll: gap, changes: gap ? [] : changes, notices };
}

const PART_QUERIES: Record<RefreshPart, readonly PullRequestQueryPart[]> = {
  snapshot: ["snapshot"],
  detail: ["detail"],
  checks: ["detail", "snapshot", "checkLog"],
  activity: ["activity", "threadComments"],
  diff: ["diff"],
  filesViewed: ["filesViewed"],
  draft: ["draft"],
  guide: ["guide"],
  links: [],
};
/**
 * Parts that can change what a branch's pull request looks like. Links embed the snapshot (the
 * session badges read state and checks from them), so the same parts make links old.
 */
const BRANCH_PARTS: ReadonlySet<RefreshPart> = new Set(["snapshot", "detail", "checks", "links"]);

/** The query parts of one pull request a change makes old, and whether links and branches are. */
export function changedQueries(parts: readonly RefreshPart[]): {
  perRef: PullRequestQueryPart[];
  links: boolean;
  forBranch: boolean;
} {
  const branch = parts.some((part) => BRANCH_PARTS.has(part));
  return {
    perRef: [...new Set(parts.flatMap((part) => PART_QUERIES[part]))],
    links: branch,
    forBranch: branch,
  };
}

/** Everything of a snapshot except when it was read; a change here means GitHub changed. */
export function snapshotChanged(previous: PullRequestSnapshot, next: PullRequestSnapshot) {
  const { observedAt: _a, stale: _b, ...before } = previous;
  const { observedAt: _c, stale: _d, ...after } = next;
  return JSON.stringify(before) !== JSON.stringify(after);
}

/** Polled parts when no stream reports changes: every read of a pull request whose snapshot moved. */
const POLLED_PARTS = changedQueries([
  "snapshot",
  "detail",
  "checks",
  "activity",
  "diff",
  "filesViewed",
]);

export const REFRESH_POLL_MS = 60_000;

/**
 * Project-wide parts a poll reads again when no stream reports their changes. A draft being
 * saved stays as typed: an older stored copy must not replace it before the save lands.
 */
export function pollFallbackParts(client: QueryClient): PullRequestQueryPart[] {
  const saving = client.isMutating({ mutationKey: REVIEW_DRAFT_SAVE_KEY }) > 0;
  return saving ? ["links", "guide", "forBranch"] : ["links", "guide", "draft", "forBranch"];
}

export type RefreshStreamHandlers = {
  snapshot(value: PullRequestRefreshSnapshot): void;
  /** The subscription closed or failed; the next poll tick opens it again. */
  down(): void;
};
export type RefreshPorts = {
  route(cwd: string): Promise<PullRequestHostRoute>;
  /** Opens the WebSocket subscription; undefined when the Host has no WebSocket route. */
  open(route: PullRequestHostRoute, handlers: RefreshStreamHandlers): (() => void) | undefined;
  snapshots(
    cwd: string,
    refs: PullRequestRef[],
  ): Promise<PullRequestsResult<"pullRequests.snapshot">>;
  startPolling(tick: () => Promise<void>, periodMs: number): () => void;
};
/** Wake notices of one Host project, with the retained checkouts that belong to it. */
export type NoticeListener = (
  notices: RefreshNotice[],
  projectId: string,
  cwds: readonly string[],
) => void;

type Interest = { refs: Map<string, { ref: PullRequestRef; count: number }>; count: number };
type RouteState =
  | { status: "pending" }
  | { status: "failed" }
  | { status: "ready"; streamKey: string };
type Stream = {
  route: PullRequestHostRoute;
  cwds: Set<string>;
  cursor?: RefreshCursor;
  close?: () => void;
  /** A snapshot arrived since the subscription opened, so changes are being reported. */
  live: boolean;
};

/**
 * Keeps cached pull request reads current. Mounted reads retain their checkout and pull request
 * here; one `{kind: "pullRequests", projectId}` subscription per Host project invalidates what
 * changed. Every 60 s the mounted pull requests are read through `pullRequests.snapshot`, which
 * renews the Host's two-minute interest lease; when no stream is live, a changed snapshot also
 * invalidates the other reads of that pull request.
 */
export class PullRequestRefreshManager {
  private readonly interests = new Map<string, Interest>();
  private readonly routes = new Map<string, RouteState>();
  private readonly streams = new Map<string, Stream>();
  private readonly listeners = new Set<NoticeListener>();
  private client: QueryClient | undefined;
  private stopPolling: (() => void) | undefined;

  constructor(private readonly ports: RefreshPorts) {}

  /** Keeps `cwd` (and `ref`, when given) refreshed until the returned release runs. */
  retain(cwd: string, ref?: PullRequestRef): () => void {
    const interest = this.interests.get(cwd) ?? { refs: new Map(), count: 0 };
    this.interests.set(cwd, interest);
    const key = ref ? pullRequestRefKey(ref) : undefined;
    if (ref && key) {
      const entry = interest.refs.get(key) ?? { ref, count: 0 };
      entry.count += 1;
      interest.refs.set(key, entry);
    } else interest.count += 1;
    this.sync();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (key) {
        const entry = interest.refs.get(key);
        if (entry && --entry.count <= 0) interest.refs.delete(key);
      } else interest.count -= 1;
      if (interest.count <= 0 && interest.refs.size === 0 && this.interests.get(cwd) === interest)
        this.interests.delete(cwd);
      this.sync();
    };
  }

  subscribeNotices(listener: NoticeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(client: QueryClient): () => void {
    this.stop();
    this.client = client;
    this.stopPolling = this.ports.startPolling(() => this.tick(), REFRESH_POLL_MS);
    this.sync();
    return () => {
      if (this.client === client) this.stop();
    };
  }

  stop(): void {
    this.stopPolling?.();
    this.stopPolling = undefined;
    this.client = undefined;
    for (const stream of this.streams.values()) stream.close?.();
    this.streams.clear();
    this.routes.clear();
  }

  /** Whether `cwd`'s project currently gets changes from a live stream (tests and diagnostics). */
  isLive(cwd: string): boolean {
    return this.streamOf(cwd)?.live === true;
  }

  /** One poll: reopen closed streams, retry failed routes, read mounted snapshots. */
  async tick(): Promise<void> {
    if (!this.client) return;
    for (const [cwd, state] of this.routes) if (state.status === "failed") this.routes.delete(cwd);
    this.sync();
    for (const stream of this.streams.values()) if (!stream.close) this.open(stream);
    // Without a live stream nothing reports new links, watch changes, the snapshots links embed,
    // finished guide runs, drafts changed elsewhere or a branch's new pull request, so every
    // retained checkout reads them again (only mounted queries refetch).
    const client = this.client;
    for (const cwd of this.interests.keys())
      if (this.routes.get(cwd)?.status === "ready" && !this.isLive(cwd))
        for (const part of pollFallbackParts(client))
          void client
            .invalidateQueries({
              queryKey: pullRequestKeys.part(cwd, part),
              ...(part === "links"
                ? { predicate: (query) => !isSessionLinksQueryRefused(query) }
                : {}),
            })
            .catch(() => {});
    await Promise.all(
      [...this.interests].map(([cwd, interest]) =>
        this.pollCwd(
          cwd,
          [...interest.refs.values()].map((entry) => entry.ref),
        ),
      ),
    );
  }

  private streamOf(cwd: string): Stream | undefined {
    const state = this.routes.get(cwd);
    return state?.status === "ready" ? this.streams.get(state.streamKey) : undefined;
  }

  private sync(): void {
    if (!this.client) return;
    for (const cwd of this.interests.keys()) if (!this.routes.has(cwd)) this.resolve(cwd);
    for (const [cwd, state] of this.routes) {
      if (this.interests.has(cwd)) continue;
      this.routes.delete(cwd);
      if (state.status !== "ready") continue;
      const stream = this.streams.get(state.streamKey);
      stream?.cwds.delete(cwd);
      if (stream && stream.cwds.size === 0) {
        stream.close?.();
        this.streams.delete(state.streamKey);
      }
    }
  }

  private resolve(cwd: string): void {
    const pending: RouteState = { status: "pending" };
    this.routes.set(cwd, pending);
    this.ports.route(cwd).then(
      (route) => {
        if (this.routes.get(cwd) !== pending) return;
        const streamKey = `${route.machineId}\n${route.projectId}`;
        let stream = this.streams.get(streamKey);
        if (!stream) {
          stream = { route, cwds: new Set(), live: false };
          this.streams.set(streamKey, stream);
          this.open(stream);
        }
        stream.cwds.add(cwd);
        this.routes.set(cwd, { status: "ready", streamKey });
      },
      () => {
        // The Host lacks the service or is unreachable now; the next tick asks again.
        if (this.routes.get(cwd) === pending) this.routes.set(cwd, { status: "failed" });
      },
    );
  }

  private open(stream: Stream): void {
    if (!stream.route.stream || stream.close) return;
    let active = true;
    let release: (() => void) | undefined;
    const end = (deferred: boolean) => {
      if (!active) return;
      active = false;
      stream.live = false;
      if (stream.close === close) stream.close = undefined;
      const run = () => release?.();
      // A failure arrives inside the runtime's own callback; release after it returns.
      if (deferred)
        void Promise.resolve()
          .then(run)
          .catch(() => {});
      else run();
    };
    const close = () => end(false);
    try {
      release = this.ports.open(stream.route, {
        snapshot: (value) => {
          if (active) this.receive(stream, value);
        },
        down: () => end(true),
      });
    } catch {
      release = undefined;
    }
    if (release && active) stream.close = close;
  }

  private receive(stream: Stream, value: PullRequestRefreshSnapshot): void {
    const client = this.client;
    if (!client) return;
    const streamRestarted = !!stream.cursor && stream.cursor.streamId !== value.streamId;
    const plan = planRefresh(stream.cursor, value);
    stream.cursor = plan.cursor;
    stream.live = true;
    for (const cwd of stream.cwds) {
      if (plan.invalidateAll) {
        if (streamRestarted) clearSessionLinksRefusals({ cwd });
        void client
          .invalidateQueries({
            queryKey: pullRequestKeys.checkout(cwd),
            ...(streamRestarted
              ? {}
              : { predicate: (query) => !isSessionLinksQueryRefused(query) }),
          })
          .catch(() => {});
        continue;
      }
      for (const change of plan.changes)
        this.invalidateRef(client, cwd, change.ref, changedQueries(change.parts));
    }
    if (plan.notices.length)
      for (const listener of this.listeners)
        listener(plan.notices, stream.route.projectId, [...stream.cwds]);
  }

  private invalidateRef(
    client: QueryClient,
    cwd: string,
    ref: PullRequestRef,
    plan: ReturnType<typeof changedQueries>,
  ): void {
    const key = pullRequestRefKey(ref);
    const invalidate = (filters: Parameters<QueryClient["invalidateQueries"]>[0]) =>
      void client.invalidateQueries(filters).catch(() => {});
    for (const part of plan.perRef) invalidate({ queryKey: pullRequestKeys.part(cwd, part, ref) });
    if (plan.links)
      invalidate({
        queryKey: pullRequestKeys.part(cwd, "links"),
        predicate: (query) => !isSessionLinksQueryRefused(query),
      });
    if (plan.forBranch)
      invalidate({
        queryKey: pullRequestKeys.part(cwd, "forBranch"),
        predicate: (query) => {
          const data = query.state.data as PullRequestSnapshot | null | undefined;
          return !data || pullRequestRefKey(data.ref) === key;
        },
      });
  }

  private async pollCwd(cwd: string, refs: PullRequestRef[]): Promise<void> {
    if (!refs.length || this.routes.get(cwd)?.status !== "ready") return;
    for (let start = 0; start < refs.length; start += PULL_REQUEST_LIMITS.snapshotRefs) {
      const chunk = refs.slice(start, start + PULL_REQUEST_LIMITS.snapshotRefs);
      let result: PullRequestsResult<"pullRequests.snapshot">;
      try {
        result = await this.ports.snapshots(cwd, chunk);
      } catch {
        // Mounted reads report their own failures; the next tick tries again.
        return;
      }
      const client = this.client;
      if (!client || !this.interests.has(cwd)) return;
      const live = this.isLive(cwd);
      for (const snapshot of result.snapshots) {
        if ("error" in snapshot) continue;
        const queryKey = pullRequestKeys.part(cwd, "snapshot", snapshot.ref);
        const previous = client.getQueryData<PullRequestSnapshot>(queryKey);
        client.setQueryData(queryKey, snapshot);
        if (!live && previous && snapshotChanged(previous, snapshot))
          this.invalidateRef(client, cwd, snapshot.ref, POLLED_PARTS);
      }
    }
  }
}

/** The real ports: Host routes from the connections layer and its WebSocket runtime. */
const hostPorts: RefreshPorts = {
  route: pullRequestHostRoute,
  open(route, handlers) {
    bindMachineEnvironment(route.machineId, route.environmentId);
    const acquired = acquireRemoteHostRuntime(route.machineId);
    if (!acquired) return undefined;
    let release: () => void;
    try {
      release = acquired.runtime.retain(
        { kind: "pullRequests", projectId: route.projectId },
        {
          parse: (data) => PullRequestRefreshSnapshotSchema.parse(data),
          commit: (value, input) => {
            if (input.isCurrent()) handlers.snapshot(value);
          },
          closed: () => handlers.down(),
          onError: () => handlers.down(),
        },
      );
    } catch {
      acquired.release();
      return undefined;
    }
    return () => {
      release();
      acquired.release();
    };
  },
  snapshots: (cwd, refs) => pullRequestRequest(cwd, "pullRequests.snapshot", { refs }),
  startPolling(tick, periodMs) {
    const polling = startForegroundPolling(tick, periodMs, { immediate: false });
    return () => polling.stop();
  },
};

let shared: PullRequestRefreshManager | undefined;

/** The window's one refresh manager. */
export function pullRequestRefresh(): PullRequestRefreshManager {
  shared ??= new PullRequestRefreshManager(hostPorts);
  return shared;
}

/** Wake notices as they arrive on any project stream this window holds open. */
export function subscribePullRequestNotices(listener: NoticeListener): () => void {
  return pullRequestRefresh().subscribeNotices(listener);
}

export function resetPullRequestRefreshForTests(): void {
  shared?.stop();
  shared = undefined;
}
