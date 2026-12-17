import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PullRequestRef,
  PullRequestRefreshSnapshot,
  PullRequestSnapshot,
  PullRequestWakeNotification,
} from "../../../shared/model/host-contracts/pull-requests";
import { hostFeatureRequest } from "../../connections/public/hostFeatureClient";
import type { PullRequestHostRoute } from "./pullRequestClient";
import {
  pullRequestKeys,
  pullRequestLinksQuery,
  resetSessionLinksRefusalsForTests,
  REVIEW_DRAFT_SAVE_KEY,
} from "./pullRequestQueries";
import {
  PullRequestRefreshManager,
  changedQueries,
  planRefresh,
  snapshotChanged,
  type RefreshPorts,
  type RefreshStreamHandlers,
} from "./refreshStream";

vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: vi.fn(),
  hostFeatureRequest: vi.fn(),
}));
vi.mock("../../connections/public/remoteMachineChannel", () => ({
  acquireRemoteHostRuntime: vi.fn(),
  bindMachineEnvironment: vi.fn(),
}));

const REF: PullRequestRef = { host: "github.com", repo: "acme/app", number: 7 };
const OTHER: PullRequestRef = { host: "github.com", repo: "acme/app", number: 8 };
const CWD = "/work/app";

function change(
  seq: number,
  ref: PullRequestRef,
  parts: PullRequestRefreshSnapshot["changes"][number]["parts"],
) {
  return { seq, key: `github.com/${ref.repo}#${ref.number}`, ref, reason: "poll" as const, parts };
}
function notification(linkId: string): PullRequestWakeNotification {
  return {
    version: 1,
    linkId,
    ref: REF,
    url: "https://github.com/acme/app/pull/7",
    outcome: "completed",
    summary: "#7: checks passed",
    events: [{ kind: "checks-passed", count: 3, required: true }],
  };
}
function notice(seq: number, linkId = "link-1", sessionId?: string) {
  return {
    seq,
    at: seq * 1_000,
    ...(sessionId ? { sessionId } : {}),
    notification: notification(linkId),
  };
}
function ring(
  streamId: string,
  revision: number,
  changes: PullRequestRefreshSnapshot["changes"] = [],
  notices: PullRequestRefreshSnapshot["notices"] = [],
): PullRequestRefreshSnapshot {
  return { streamId, revision, changes, notices };
}
function snapshot(
  ref: PullRequestRef,
  overrides: Partial<PullRequestSnapshot> = {},
): PullRequestSnapshot {
  return {
    ref,
    url: `https://github.com/${ref.repo}/pull/${ref.number}`,
    title: "Title",
    state: "open",
    isDraft: false,
    headBranch: "feature",
    baseBranch: "main",
    headSha: "a".repeat(40),
    updatedAt: "2026-12-01T00:00:00Z",
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    reviewDecision: null,
    mergeability: "mergeable",
    mergeState: "clean",
    checks: {
      state: "pending",
      total: 2,
      running: 1,
      passed: 1,
      failed: 0,
      awaitingApproval: 0,
      requiredTotal: 0,
      failing: [],
    },
    observedAt: 1,
    ...overrides,
  };
}

describe("planRefresh", () => {
  it("takes the first snapshot as the starting point without invalidating or notifying", () => {
    const plan = planRefresh(undefined, ring("s1", 4, [change(3, REF, ["detail"])], [notice(4)]));
    expect(plan).toEqual({
      cursor: { streamId: "s1", seq: 4 },
      invalidateAll: false,
      changes: [],
      notices: [],
    });
  });

  it("returns only changes and notices past the cursor", () => {
    const plan = planRefresh(
      { streamId: "s1", seq: 2 },
      ring(
        "s1",
        4,
        [change(1, REF, ["detail"]), change(2, REF, ["checks"]), change(3, OTHER, ["diff"])],
        [notice(4)],
      ),
    );
    expect(plan.invalidateAll).toBe(false);
    expect(plan.changes.map((row) => row.seq)).toEqual([3]);
    expect(plan.notices.map((row) => row.seq)).toEqual([4]);
    expect(plan.cursor).toEqual({ streamId: "s1", seq: 4 });
  });

  it("invalidates everything when the ring dropped a change the client never saw", () => {
    const plan = planRefresh(
      { streamId: "s1", seq: 2 },
      ring("s1", 6, [change(5, REF, ["detail"]), change(6, REF, ["checks"])], [notice(4)]),
    );
    expect(plan.invalidateAll).toBe(true);
    expect(plan.changes).toEqual([]);
    expect(plan.notices.map((row) => row.seq)).toEqual([4]);
  });

  it("invalidates everything and reports the new ring's notices after a Host restart", () => {
    const plan = planRefresh(
      { streamId: "s1", seq: 9 },
      ring("s2", 2, [change(1, REF, ["detail"])], [notice(2)]),
    );
    expect(plan.invalidateAll).toBe(true);
    expect(plan.notices.map((row) => row.seq)).toEqual([2]);
    expect(plan.cursor).toEqual({ streamId: "s2", seq: 2 });
  });

  it("does nothing for a repeated revision", () => {
    const cursor = { streamId: "s1", seq: 3 };
    expect(planRefresh(cursor, ring("s1", 3, [change(3, REF, ["detail"])]))).toEqual({
      cursor,
      invalidateAll: false,
      changes: [],
      notices: [],
    });
  });
});

describe("changedQueries", () => {
  it("maps stream parts onto query parts", () => {
    expect(changedQueries(["checks"])).toEqual({
      perRef: ["detail", "snapshot", "checkLog"],
      links: true,
      forBranch: true,
    });
    expect(changedQueries(["activity", "links"])).toEqual({
      perRef: ["activity", "threadComments"],
      links: true,
      forBranch: true,
    });
    expect(changedQueries(["draft"]).forBranch).toBe(false);
  });

  it("makes links old whenever the snapshot they embed changes", () => {
    for (const part of ["snapshot", "detail", "checks", "links"] as const)
      expect(changedQueries([part]).links, part).toBe(true);
    for (const part of ["activity", "diff", "filesViewed", "draft", "guide"] as const)
      expect(changedQueries([part]).links, part).toBe(false);
  });
});

describe("snapshotChanged", () => {
  it("ignores the read time and stale marker", () => {
    expect(snapshotChanged(snapshot(REF), snapshot(REF, { observedAt: 99, stale: true }))).toBe(
      false,
    );
    expect(snapshotChanged(snapshot(REF), snapshot(REF, { headSha: "b".repeat(40) }))).toBe(true);
  });
});

function harness(options: { stream?: boolean; wsRoute?: boolean } = {}) {
  const { stream = true, wsRoute = true } = options;
  const route: PullRequestHostRoute = {
    machineId: "machine-1",
    environmentId: "env-1",
    projectId: "project-1",
    stream,
  };
  let handlers: RefreshStreamHandlers | undefined;
  let tick: (() => Promise<void>) | undefined;
  const close = vi.fn();
  const ports: RefreshPorts = {
    route: vi.fn(async () => route),
    open: vi.fn((_route, next: RefreshStreamHandlers) => {
      if (!wsRoute) return undefined;
      handlers = next;
      return close;
    }),
    snapshots: vi.fn(async (_cwd: string, refs: PullRequestRef[]) => ({
      snapshots: refs.map((ref) => snapshot(ref)),
    })),
    startPolling: (next) => {
      tick = next;
      return () => {
        tick = undefined;
      };
    },
  };
  const client = new QueryClient();
  const invalidated: unknown[][] = [];
  const original = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((filters) => {
    invalidated.push([...(filters?.queryKey ?? [])]);
    return original(filters);
  }) as QueryClient["invalidateQueries"];
  const manager = new PullRequestRefreshManager(ports);
  return {
    manager,
    ports,
    client,
    invalidated,
    close,
    handlers: () => handlers!,
    tick: () => tick!(),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("PullRequestRefreshManager", () => {
  afterEach(() => {
    resetSessionLinksRefusalsForTests();
    vi.mocked(hostFeatureRequest).mockReset();
    vi.restoreAllMocks();
  });

  it("invalidates the changed parts of mounted checkouts from the WebSocket stream", async () => {
    const h = harness();
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    expect(h.ports.open).toHaveBeenCalledTimes(1);
    h.handlers().snapshot(ring("s1", 2));
    expect(h.invalidated).toEqual([]);
    expect(h.manager.isLive(CWD)).toBe(true);
    // A live stream reports link changes itself; the tick only renews the lease.
    await h.tick();
    expect(h.invalidated).toEqual([]);
    h.handlers().snapshot(ring("s1", 3, [change(3, REF, ["checks"])]));
    expect(h.invalidated).toEqual([
      pullRequestKeys.part(CWD, "detail", REF),
      pullRequestKeys.part(CWD, "snapshot", REF),
      pullRequestKeys.part(CWD, "checkLog", REF),
      pullRequestKeys.part(CWD, "links"),
      pullRequestKeys.part(CWD, "forBranch"),
    ]);
  });

  it("invalidates every read of the checkout on a new stream id and reports its notices", async () => {
    const h = harness();
    const heard = vi.fn();
    h.manager.subscribeNotices(heard);
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    h.handlers().snapshot(ring("s1", 5));
    h.handlers().snapshot(ring("s2", 1, [], [notice(1)]));
    expect(h.invalidated).toEqual([pullRequestKeys.checkout(CWD)]);
    expect(heard).toHaveBeenCalledWith([notice(1)], "project-1", [CWD]);
  });

  it("shares one stream per Host project and closes it when the last reader leaves", async () => {
    const h = harness();
    const first = h.manager.retain(CWD, REF);
    const second = h.manager.retain("/work/app-worktree", OTHER);
    h.manager.start(h.client);
    await settle();
    expect(h.ports.open).toHaveBeenCalledTimes(1);
    first();
    expect(h.close).not.toHaveBeenCalled();
    second();
    expect(h.close).toHaveBeenCalledTimes(1);
  });

  it("renews the lease with a snapshot read on every tick while the stream is live", async () => {
    const h = harness();
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    h.handlers().snapshot(ring("s1", 1));
    h.client.setQueryData(
      pullRequestKeys.part(CWD, "snapshot", REF),
      snapshot(REF, { headSha: "c".repeat(40) }),
    );
    await h.tick();
    expect(h.ports.snapshots).toHaveBeenCalledWith(CWD, [REF]);
    expect(h.client.getQueryData(pullRequestKeys.part(CWD, "snapshot", REF))).toEqual(
      snapshot(REF),
    );
    // The live stream reports changes itself, so the poll invalidates nothing.
    expect(h.invalidated).toEqual([]);
  });

  it("falls back to snapshot polling when the Host has no WebSocket route", async () => {
    const h = harness({ wsRoute: false });
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    expect(h.manager.isLive(CWD)).toBe(false);
    await h.tick();
    // Nothing reports link, guide, draft or branch changes without a stream, so each tick reads
    // them again.
    expect(h.invalidated).toEqual([
      pullRequestKeys.part(CWD, "links"),
      pullRequestKeys.part(CWD, "guide"),
      pullRequestKeys.part(CWD, "draft"),
      pullRequestKeys.part(CWD, "forBranch"),
    ]);
    h.client.setQueryData(
      pullRequestKeys.part(CWD, "snapshot", REF),
      snapshot(REF, { headSha: "c".repeat(40) }),
    );
    await h.tick();
    expect(h.invalidated).toContainEqual(pullRequestKeys.part(CWD, "detail", REF));
    expect(h.invalidated).toContainEqual(pullRequestKeys.part(CWD, "activity", REF));
    expect(h.invalidated).toContainEqual(pullRequestKeys.part(CWD, "diff", REF));
    expect(h.invalidated).toContainEqual(pullRequestKeys.part(CWD, "filesViewed", REF));
    // Each tick tries the route again.
    expect(h.ports.open).toHaveBeenCalledTimes(3);
  });

  it("leaves a draft being saved alone while polling", async () => {
    const h = harness({ wsRoute: false });
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    let finish!: () => void;
    void h.client
      .getMutationCache()
      .build(h.client, {
        mutationKey: REVIEW_DRAFT_SAVE_KEY,
        mutationFn: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      })
      .execute(undefined);
    await h.tick();
    expect(h.invalidated).not.toContainEqual(pullRequestKeys.part(CWD, "draft"));
    expect(h.invalidated).toContainEqual(pullRequestKeys.part(CWD, "guide"));
    finish();
  });

  it("polls when the stream drops and reopens it on the next tick", async () => {
    const h = harness();
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    h.handlers().snapshot(ring("s1", 1));
    h.handlers().down();
    await settle();
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.manager.isLive(CWD)).toBe(false);
    await h.tick();
    expect(h.ports.open).toHaveBeenCalledTimes(2);
  });

  it("does not open a stream the Host does not advertise", async () => {
    const h = harness({ stream: false });
    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    expect(h.ports.open).not.toHaveBeenCalled();
  });

  it("skips definitively refused session links on stream/poll invalidations and clears them on Host restart", async () => {
    const h = harness();
    vi.mocked(hostFeatureRequest).mockRejectedValueOnce(
      new Error("Host rejected request: Session belongs to another project."),
    );
    const linksOpts = pullRequestLinksQuery(CWD, "foreign-session");
    await expect(h.client.fetchQuery({ ...linksOpts, retry: false })).rejects.toThrow(
      "Session belongs to another project.",
    );
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    h.manager.retain(CWD, REF);
    h.manager.start(h.client);
    await settle();
    h.handlers().snapshot(ring("s1", 2));
    // Live change touching links must not re-fire the refused per-session query.
    h.handlers().snapshot(ring("s1", 3, [change(3, REF, ["links"])]));
    await settle();
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    // Non-live fallback poll must also leave the refused per-session query alone.
    h.handlers().down();
    await settle();
    await h.tick();
    await settle();
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    // Host restart (new streamId) clears the refusal latch so the next read can recover.
    vi.mocked(hostFeatureRequest).mockResolvedValueOnce({ links: [] });
    h.handlers().snapshot(ring("s2", 1));
    await expect(h.client.fetchQuery({ ...linksOpts, retry: false })).resolves.toEqual([]);
    expect(hostFeatureRequest).toHaveBeenCalledTimes(2);
  });
});
