import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  PULL_REQUEST_LIMITS,
  pullRequestError,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestSnapshot,
  type PullRequestWakeNotification,
} from "../../src/shared/model/host-contracts/pull-requests";
import { HostAuthorityFenceError } from "../storage/authority-fence";
import { HostStore } from "../store";
import { RequestAuthorizationError } from "../store-db";
import { GITHUB_CAPABILITIES } from "./github/github-provider";
import type { PullRequestFingerprint, PullRequestProvider } from "./provider";
import type { PullRequestGit } from "./pull-request-git";
import { PullRequestService, snapshotOf } from "./pull-request-service";
import { PullRequestStorage } from "./pull-request-storage";
import {
  ACTIVE_CADENCE_MS,
  LINKED_CADENCE_MS,
  OBSERVED_LEASE_MS,
  WATCHED_QUIET_CADENCE_MS,
} from "./pull-request-sweep";

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const BASE = "c".repeat(40);
const ref = (number: number, repo = "acme/app"): PullRequestRef => ({
  host: "github.com",
  repo,
  number,
});

function detail(number: number, overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    ref: ref(number),
    url: `https://github.com/acme/app/pull/${number}`,
    title: `PR ${number}`,
    state: "open",
    isDraft: false,
    headBranch: "feature",
    baseBranch: "main",
    headSha: HEAD,
    updatedAt: "2026-12-09T10:00:00Z",
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    reviewDecision: null,
    mergeability: "mergeable",
    mergeState: "clean",
    checks: {
      state: "passing",
      total: 1,
      running: 0,
      passed: 1,
      failed: 0,
      awaitingApproval: 0,
      requiredTotal: 0,
      failing: [],
    },
    observedAt: 1,
    body: "",
    createdAt: "2026-12-09T09:00:00Z",
    labels: [],
    reviewers: [],
    checkRuns: [
      { id: "c1", name: "lint", required: false, status: "failure", jobId: 7 },
      { id: "c2", name: "test", required: true, status: "success", jobId: 8 },
    ],
    mergeMethods: ["squash"],
    autoMergeAllowed: false,
    viewer: {
      login: "me",
      canMerge: true,
      canUpdate: true,
      didAuthor: true,
      canUpdateBranch: true,
    },
    capabilities: GITHUB_CAPABILITIES,
    ...overrides,
  };
}

const activity: PullRequestActivity = {
  comments: [],
  reviewThreads: [],
  commits: [],
  commentCount: 0,
  truncated: false,
};

const print = (
  number: number,
  status = "s1",
  remarks = "r1",
  state: PullRequestFingerprint["state"] = "open",
) => ({ ref: ref(number), state, headSha: HEAD, status, remarks }) satisfies PullRequestFingerprint;

const stores: HostStore[] = [];
const services: PullRequestService[] = [];
const tempDirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const service of services.splice(0)) await service.close();
  for (const store of stores.splice(0)) await store.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(options: { git?: PullRequestGit } = {}) {
  const store = new HostStore(":memory:");
  stores.push(store);
  const details = new Map<number, PullRequestDetail>();
  const prints = new Map<number, PullRequestFingerprint>();
  const provider = {
    capabilities: GITHUB_CAPABILITIES,
    snapshots: vi.fn<PullRequestProvider["snapshots"]>(async (refs) =>
      refs.map((entry) => {
        const found = details.get(entry.number);
        return found
          ? snapshotOf(found)
          : { ref: entry, error: "PULL_REQUEST_NOT_FOUND: no such pull request" };
      }),
    ),
    detail: vi.fn(async (entry: PullRequestRef) => {
      const found = details.get(entry.number);
      if (!found) throw pullRequestError("NOT_FOUND", "no such pull request");
      return found;
    }),
    activity: vi.fn(async () => activity),
    fingerprints: vi.fn(async (refs: readonly PullRequestRef[]) =>
      refs.map(
        (entry) => prints.get(entry.number) ?? { ref: entry, error: "PULL_REQUEST_NOT_FOUND: x" },
      ),
    ),
    forBranch: vi.fn(async (repo: string, branch: string) =>
      repo === "acme/app" && branch === "feature" ? snapshotOf(details.get(1)!) : null,
    ),
    diff: vi.fn(async () => ({
      headSha: HEAD,
      baseSha: BASE,
      patch: "diff --git a/x b/x\n",
      files: [{ path: "x", status: "modified", additions: 1, deletions: 0 }],
      truncated: false,
    })),
    action: vi.fn(async () => undefined),
    editPullRequest: vi.fn(async () => undefined),
    submitReview: vi.fn(async () => ({ reviewId: "r1" })),
    rerunChecks: vi.fn(async (_ref: PullRequestRef, checks: readonly { id: string }[]) => ({
      rerun: checks.map((check) => check.id),
      notes: [],
    })),
    quota: () => ({ resources: [{ resource: "graphql", remaining: 4, limit: 5, resetAt: 9 }] }),
  };
  const clock = { now: 1_000_000 };
  const wall = { now: 1_700_000_000_000 };
  const service = new PullRequestService({
    provider: provider as unknown as PullRequestProvider,
    storage: new PullRequestStorage(store),
    archive: { record: vi.fn(async () => undefined), forget: vi.fn(async () => undefined) },
    projects: {
      project: async (id) => {
        if (id !== "p1") throw new Error("Project not found");
        return { cwd: "/repo" };
      },
      resolveWorktree: async (root, requested) => {
        if (requested !== root && requested !== "/repo-wt") throw new Error("Not a worktree");
        return String(requested);
      },
    },
    sessions: {
      session: async (id) => ({
        projectId: id === "other" ? "p2" : "p1",
        session: { cwd: "/repo", worktreeCwd: "" },
      }),
      membership: async (id) => ({ projectId: id === "other" ? "p2" : "p1" }),
    },
    git: options.git,
    clock: () => clock.now,
    now: () => wall.now,
    streamId: "stream-1",
  });
  services.push(service);
  /** Advances both clocks, as a real minute would. */
  const advance = (ms: number) => {
    clock.now += ms;
    wall.now += ms;
  };
  return { service, provider, details, prints, clock, wall, advance, store };
}

describe("pull request service reads", () => {
  it("reads every missing snapshot in one batch and serves the cache afterwards", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    s.details.set(2, detail(2));
    const first = await s.service.snapshots("p1", [ref(1), ref(2), ref(3)]);
    expect(s.provider.snapshots).toHaveBeenCalledTimes(1);
    expect(s.provider.snapshots.mock.calls[0]![0]).toHaveLength(3);
    expect(first.snapshots[0]).toMatchObject({ title: "PR 1" });
    expect(first.snapshots[2]).toEqual({
      ref: ref(3),
      error: "PULL_REQUEST_NOT_FOUND: no such pull request",
    });
    await s.service.snapshots("p1", [ref(1), ref(2)]);
    expect(s.provider.snapshots).toHaveBeenCalledTimes(1);
    await s.service.snapshots("p1", [ref(1)], true);
    expect(s.provider.snapshots).toHaveBeenCalledTimes(2);
  });

  it("answers a foreign ref with an error entry instead of calling GitHub", async () => {
    const s = setup();
    const result = await s.service.snapshots("p1", [
      { host: "github.com", repo: "../x", number: 1 },
    ]);
    expect(result.snapshots[0]).toMatchObject({
      error: expect.stringMatching(/^PULL_REQUEST_UNSUPPORTED/),
    });
    expect(s.provider.snapshots).not.toHaveBeenCalled();
  });

  it("finds a checkout branch's pull request through a project worktree only", async () => {
    const git: PullRequestGit = {
      branch: async () => "feature",
      githubRemotes: async () => ({ origin: "acme/app" }),
      hasCommits: async () => false,
      fullDiff: async () => "",
    };
    const s = setup({ git });
    s.details.set(1, detail(1));
    expect((await s.service.forBranch("p1", "/repo-wt")).snapshot).toMatchObject({ ref: ref(1) });
    await expect(s.service.forBranch("p1", "/elsewhere")).rejects.toThrow(/worktree/);
    await s.service.forBranch("p1", "/repo-wt");
    expect(s.provider.forBranch).toHaveBeenCalledTimes(1);
  });

  it("asks again for a branch that had no pull request, so a new one shows at once", async () => {
    const git: PullRequestGit = {
      branch: async () => "feature",
      githubRemotes: async () => ({ origin: "acme/app" }),
      hasCommits: async () => false,
      fullDiff: async () => "",
    };
    const s = setup({ git });
    s.details.set(1, detail(1));
    s.provider.forBranch.mockResolvedValueOnce(null);
    expect((await s.service.forBranch("p1", "/repo-wt")).snapshot).toBeNull();
    expect((await s.service.forBranch("p1", "/repo-wt")).snapshot).toMatchObject({ ref: ref(1) });
    expect(s.provider.forBranch).toHaveBeenCalledTimes(2);
  });

  it("passes the checked-out branch to githubRemotes and batches cold link snapshot decoration", async () => {
    const githubRemotes = vi.fn(async () => ({ origin: "acme/app" }));
    const git: PullRequestGit = {
      branch: vi.fn(async () => "feature"),
      githubRemotes,
      hasCommits: async () => false,
      fullDiff: async () => "",
    };
    const s = setup({ git });
    s.details.set(1, detail(1));
    s.details.set(2, detail(2));
    await s.service.forBranch("p1", "/repo-wt");
    expect(githubRemotes).toHaveBeenCalledWith("/repo-wt", "feature");

    // Populate persisted cache and links, then read from a fresh cold service sharing the store.
    await s.service.linkSet("p1", "s1", ref(1), "user");
    s.advance(1);
    await s.service.linkSet("p1", "s1", ref(2), "user");
    await s.service.cache.flush();
    const coldStorage = new PullRequestStorage(stores[stores.length - 1]!);
    const rowSpy = vi.spyOn(coldStorage, "cacheRow");
    const cold = new PullRequestService({
      provider: s.provider as unknown as PullRequestProvider,
      storage: coldStorage,
      archive: { record: vi.fn(async () => undefined), forget: vi.fn(async () => undefined) },
      projects: {
        project: async () => ({ cwd: "/repo" }),
        resolveWorktree: async (_root, requested) => String(requested),
      },
      sessions: {
        session: async () => ({ projectId: "p1", session: { cwd: "/repo", worktreeCwd: "" } }),
        membership: async () => ({ projectId: "p1" }),
      },
      git,
      streamId: "stream-2",
    });
    services.push(cold);
    const listed = await cold.listLinks("p1");
    expect(listed.links.map((link) => link.snapshot?.ref.number)).toEqual([1, 2]);
    expect(rowSpy).not.toHaveBeenCalled();
  });

  it("builds a full-context diff from the checkout when it has both commits", async () => {
    const fullDiff = vi.fn(async () => "diff --git a/x b/x\n@@ whole file @@\n");
    const git: PullRequestGit = {
      branch: async () => null,
      githubRemotes: async () => ({}),
      hasCommits: vi.fn(async () => true),
      fullDiff,
    };
    const s = setup({ git });
    s.details.set(1, detail(1));
    const diff = await s.service.diff("p1", ref(1), { fullContext: true });
    expect(diff.patch).toContain("whole file");
    expect(diff.files).toHaveLength(1);
    expect(fullDiff).toHaveBeenCalledWith("/repo", BASE, HEAD, true);
    vi.mocked(git.hasCommits).mockResolvedValue(false);
    const other = await s.service.diff("p1", ref(1), { fullContext: true, commit: NEXT });
    expect(other.patch).toBe("diff --git a/x b/x\n");
  });
});

describe("pull request service writes", () => {
  it("refuses a merge when the head moved and validates the SHA format", async () => {
    const s = setup();
    s.details.set(1, detail(1, { headSha: NEXT }));
    await expect(
      s.service.action("p1", ref(1), "merge", { expectedHeadSha: HEAD }),
    ).rejects.toThrow(/^PULL_REQUEST_HEAD_MOVED:/);
    await expect(
      s.service.action("p1", ref(1), "ready", { expectedHeadSha: "abc" }),
    ).rejects.toThrow(/40-character/);
    expect(s.provider.action).not.toHaveBeenCalled();
    expect(s.service.endedBy(ref(1), "s1")).toBeUndefined();
  });

  it("merges on the current head, marks it the owner's and announces the change", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    const result = await s.service.action("p1", ref(1), "merge", {
      expectedHeadSha: HEAD.toUpperCase(),
      method: "squash",
    });
    expect(result.title).toBe("PR 1");
    expect(s.provider.action).toHaveBeenCalledWith(
      ref(1),
      "merge",
      { expectedHeadSha: HEAD, method: "squash" },
      { mode: "interactive" },
    );
    // The owner's end is no session's own: every watch learns it was the owner.
    expect(s.service.endedBy(ref(1), "s1")).toBe("owner");
    expect(s.service.endedBy(ref(1), "s2")).toBe("owner");
    const stream = s.service.refreshSnapshot("p1");
    expect(stream.streamId).toBe("stream-1");
    expect(stream.changes.at(-1)).toMatchObject({
      key: "github.com/acme/app#1",
      reason: "mutation",
      parts: ["snapshot", "detail", "checks"],
    });
  });

  it("reruns failed checks and reopens watches", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    const reopened = vi.fn();
    s.service.onReopen = reopened;
    expect(await s.service.checksRerun("p1", ref(1), { failed: true })).toEqual({
      rerun: ["c1"],
      notes: [],
    });
    expect(await s.service.checksRerun("p1", ref(1), { checkIds: ["gone"] })).toEqual({
      rerun: [],
      notes: ["gone: not a check of the head commit."],
    });
    expect(reopened).toHaveBeenCalledTimes(1);
    expect(s.service.refreshSnapshot("p1").changes.at(-1)?.reason).toBe("rerun");
  });

  it("marks an agent's end as that session's own, and clears a mark whose write failed", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    await s.service.action("p1", ref(1), "merge", { expectedHeadSha: HEAD, sessionId: "s1" });
    expect(s.service.endedBy(ref(1), "s1")).toBe("session");
    expect(s.service.endedBy(ref(1), "s2")).toBeUndefined();
    s.details.set(2, detail(2));
    s.provider.action.mockRejectedValueOnce(new Error("auto-merge is off"));
    await expect(
      s.service.action("p1", ref(2), "enable-auto-merge", {
        expectedHeadSha: HEAD,
        sessionId: "s1",
      }),
    ).rejects.toThrow("auto-merge is off");
    expect(s.service.endedBy(ref(2), "s1")).toBeUndefined();
    await s.service.action("p1", ref(2), "enable-auto-merge", {
      expectedHeadSha: HEAD,
      sessionId: "s1",
    });
    expect(s.service.endedBy(ref(2), "s1")).toBe("session");
  });

  it("keeps a detail read across a write from storing the old snapshot again", async () => {
    const s = setup();
    s.details.set(1, detail(1, { title: "old" }));
    let release: (() => void) | undefined;
    s.provider.detail.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return detail(1, { title: "old" });
    });
    const reading = s.service.detail("p1", ref(1), true);
    await vi.waitFor(() => expect(release).toBeDefined());
    s.details.set(1, detail(1, { title: "new" }));
    await s.service.edit("p1", ref(1), { title: "new" });
    release!();
    await reading;
    const [snapshot] = (await s.service.snapshots("p1", [ref(1)])).snapshots;
    expect(snapshot).toMatchObject({ title: "new" });
  });

  it("keys the whole pull request diff by its base and head", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    await s.service.diff("p1", ref(1));
    await s.service.diff("p1", ref(1));
    expect(s.provider.diff).toHaveBeenCalledTimes(1);
    // Retargeted to another base on the same head: a new diff.
    s.details.set(1, detail(1, { baseBranch: "release" }));
    await s.service.snapshots("p1", [ref(1)], true);
    await s.service.diff("p1", ref(1));
    expect(s.provider.diff).toHaveBeenCalledTimes(2);
  });

  it("keeps the draft's unsent line comments when a review is sent without them", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    const comment = { id: "d1", path: "x", side: "new" as const, line: 3, body: "Rename" };
    await s.service.setDraft("p1", {
      ref: ref(1),
      headSha: HEAD,
      body: "",
      comments: [comment],
    });
    // An approval from the phone carries a verdict only.
    await s.service.submitReview("p1", ref(1), {
      expectedHeadSha: HEAD,
      verdict: "approve",
      body: "",
    });
    expect((await s.service.draft(ref(1))).draft?.comments).toEqual([comment]);
    await s.service.submitReview("p1", ref(1), {
      expectedHeadSha: HEAD,
      verdict: "comment",
      body: "",
      comments: [{ ...comment, id: "c1" }],
    });
    expect((await s.service.draft(ref(1))).draft).toBeNull();
  });
});

describe("links, watches and the legacy trio", () => {
  it("links for the phone as a user link that watches until checks finish", async () => {
    const s = setup();
    s.details.set(12, detail(12));
    const linked = await s.service.legacyLink("p1", "s1", {
      url: "https://github.com/acme/app/pull/12",
    });
    expect(linked).toMatchObject({
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      state: "OPEN",
    });
    const [link] = (await s.service.listLinks("p1", "s1")).links;
    expect(link).toMatchObject({ id: linked.watchId, source: "user" });
    expect(link!.watch).toMatchObject({ until: "checks", startedBy: "user", baseline: "all" });
    expect((await s.service.legacyLinked("p1", "s1")).watches).toEqual([
      expect.objectContaining({ watchId: linked.watchId, number: 12, state: "OPEN" }),
    ]);
    expect(await s.service.legacyUnlink("p1", "s2", linked.watchId)).toEqual({ removed: false });
    expect(await s.service.legacyUnlink("p1", "s1", linked.watchId)).toEqual({ removed: true });
  });

  it("refuses an ended pull request and a session of another project", async () => {
    const s = setup();
    s.details.set(3, detail(3, { state: "merged" }));
    await expect(
      s.service.legacyLink("p1", "s1", { url: "https://github.com/acme/app/pull/3" }),
    ).rejects.toThrow("This pull request is already merged.");
    await expect(s.service.linkSet("p1", "other", ref(3))).rejects.toThrow(/another project/);
  });

  it("starts, retargets and stops a watch on a link", async () => {
    const s = setup();
    s.details.set(5, detail(5));
    const { link } = await s.service.linkSet("p1", "s1", ref(5));
    expect(link.watch).toBeUndefined();
    const started = await s.service.watchSet("p1", { linkId: link.id, watching: true });
    expect(started.link.watch?.until).toBe("checks");
    const retargeted = await s.service.watchSet("p1", {
      linkId: link.id,
      watching: true,
      until: "merged",
    });
    expect(retargeted.link.watch?.until).toBe("merged");
    const stopped = await s.service.watchSet("p1", { linkId: link.id, watching: false });
    expect(stopped.link.watch).toBeUndefined();
    expect(stopped.link.endedWatch?.reason).toBe("stopped");
    await expect(s.service.watchSet("p2", { linkId: link.id, watching: true })).rejects.toThrow(
      /^PULL_REQUEST_NOT_FOUND/,
    );
  });
});

describe("refresh ring", () => {
  it("keeps the last 64 changes and 20 notices under one sequence", () => {
    const s = setup();
    const refreshed = vi.fn();
    s.service.onRefresh = refreshed;
    for (let i = 0; i < 70; i += 1) s.service.changed(ref(1), ["p1"], "poll", ["snapshot"]);
    const notification: PullRequestWakeNotification = {
      version: 1,
      linkId: "l1",
      ref: ref(1),
      url: "https://github.com/acme/app/pull/1",
      outcome: "completed",
      summary: "#1: checks passed",
      events: [],
    };
    for (let i = 0; i < 25; i += 1) s.service.notice("p1", notification, "s1");
    const stream = s.service.refreshSnapshot("p1");
    expect(stream.changes).toHaveLength(PULL_REQUEST_LIMITS.refreshChanges);
    expect(stream.notices).toHaveLength(PULL_REQUEST_LIMITS.refreshNotices);
    expect(stream.changes[0]!.seq).toBe(7);
    expect(stream.revision).toBe(95);
    expect(stream.notices.at(-1)).toMatchObject({ seq: 95, sessionId: "s1" });
    expect(refreshed).toHaveBeenCalledTimes(95);
    expect(s.service.refreshSnapshot("p2")).toEqual({
      streamId: "stream-1",
      revision: 0,
      changes: [],
      notices: [],
    });
  });
});

describe("the one poll", () => {
  it("polls an observed pull request every 30 s while the lease lasts and rereads what changed", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    s.prints.set(1, print(1));
    await s.service.detail("p1", ref(1));
    s.provider.detail.mockClear();
    await s.service.sweep.tick();
    expect(s.provider.fingerprints).toHaveBeenCalledTimes(1);
    s.clock.now += 10_000;
    await s.service.sweep.tick();
    expect(s.provider.fingerprints).toHaveBeenCalledTimes(1);
    s.clock.now += ACTIVE_CADENCE_MS;
    s.prints.set(1, print(1, "s2", "r2"));
    await s.service.sweep.tick();
    expect(s.provider.detail).toHaveBeenCalledTimes(1);
    expect(s.provider.activity).toHaveBeenCalledTimes(1);
    expect(s.service.refreshSnapshot("p1").changes.at(-1)).toMatchObject({
      reason: "poll",
      parts: ["snapshot", "detail", "checks", "activity"],
    });
    s.clock.now += OBSERVED_LEASE_MS;
    s.provider.fingerprints.mockClear();
    await s.service.sweep.tick();
    expect(s.provider.fingerprints).not.toHaveBeenCalled();
  });

  it("hands watched pull requests to the watch engine and drops merged ones once unwatched", async () => {
    const s = setup();
    s.details.set(2, detail(2));
    s.prints.set(2, print(2));
    const { link } = await s.service.linkSet("p1", "s1", ref(2));
    await s.service.watchSet("p1", { linkId: link.id, watching: true });
    const swept = vi.fn();
    s.service.onSwept = swept;
    s.clock.now += OBSERVED_LEASE_MS + 1;
    await s.service.sweep.tick();
    expect(swept).toHaveBeenCalledWith(
      ref(2),
      expect.objectContaining({ title: "PR 2" }),
      activity,
    );
    // A baseline still pending keeps the 30 s cadence.
    s.clock.now += ACTIVE_CADENCE_MS;
    await s.service.sweep.tick();
    expect(swept).toHaveBeenCalledTimes(2);
    s.details.set(2, detail(2, { state: "merged" }));
    s.prints.set(2, print(2, "merged", "r1", "merged"));
    s.clock.now += ACTIVE_CADENCE_MS;
    await s.service.sweep.tick();
    expect(swept).toHaveBeenLastCalledWith(
      ref(2),
      expect.objectContaining({ state: "merged" }),
      activity,
    );
    // The watch engine ends the watch on that read; then the pull request leaves the poll.
    await s.service.watchSet("p1", { linkId: link.id, watching: false });
    s.provider.fingerprints.mockClear();
    s.clock.now += WATCHED_QUIET_CADENCE_MS;
    await s.service.sweep.tick();
    expect(s.provider.fingerprints).not.toHaveBeenCalled();
  });

  it("keeps a watched pull request merged outside the poll until its watch reads the end", async () => {
    const s = setup();
    s.details.set(2, detail(2));
    s.prints.set(2, print(2));
    const { link } = await s.service.linkSet("p1", "s1", ref(2));
    await s.service.watchSet("p1", { linkId: link.id, watching: true, until: "merged" });
    const swept = vi.fn();
    s.service.onSwept = swept;
    s.advance(OBSERVED_LEASE_MS + 1);
    await s.service.sweep.tick();
    expect(swept).toHaveBeenCalledTimes(1);
    // A client (or a merge through Bycoda) sees the merge before the poll does.
    s.details.set(2, detail(2, { state: "merged" }));
    s.prints.set(2, print(2, "merged", "r1", "merged"));
    await s.service.detail("p1", ref(2), true);
    s.advance(ACTIVE_CADENCE_MS);
    await s.service.sweep.tick();
    expect(swept).toHaveBeenLastCalledWith(
      ref(2),
      expect.objectContaining({ state: "merged" }),
      activity,
    );
  });

  it("reads a watched pull request from GitHub after a restart instead of day-old cache", async () => {
    const s = setup();
    s.details.set(3, detail(3, { title: "old" }));
    s.prints.set(3, print(3));
    await s.service.detail("p1", ref(3));
    const { link } = await s.service.linkSet("p1", "s1", ref(3));
    await s.service.watchSet("p1", { linkId: link.id, watching: true });
    s.details.set(3, detail(3, { title: "new" }));
    s.advance(2 * 60 * 60_000);
    const swept = vi.fn();
    s.service.onSwept = swept;
    await s.service.sweep.tick();
    expect(swept).toHaveBeenCalledWith(ref(3), expect.objectContaining({ title: "new" }), activity);
  });

  it("does not take a status change as seen until a current read shows it", async () => {
    const s = setup();
    s.details.set(4, detail(4, { title: "before" }));
    s.prints.set(4, print(4));
    const { link } = await s.service.linkSet("p1", "s1", ref(4));
    await s.service.watchSet("p1", { linkId: link.id, watching: true });
    const swept = vi.fn();
    s.service.onSwept = swept;
    s.advance(OBSERVED_LEASE_MS + 1);
    await s.service.sweep.tick();
    expect(swept).toHaveBeenCalledTimes(1);
    // The status changes, but the reread fails and only the stale cache answers.
    s.details.set(4, detail(4, { title: "after" }));
    s.prints.set(4, print(4, "s2"));
    s.provider.detail.mockRejectedValueOnce(pullRequestError("NETWORK", "offline"));
    s.advance(ACTIVE_CADENCE_MS);
    await s.service.sweep.tick();
    expect(swept).toHaveBeenCalledTimes(1);
    // The next tick reads again and evaluates the new detail.
    s.advance(ACTIVE_CADENCE_MS);
    await s.service.sweep.tick();
    expect(swept).toHaveBeenLastCalledWith(
      ref(4),
      expect.objectContaining({ title: "after" }),
      activity,
    );
  });

  it("rereads after a rerun before a watch evaluates, even when the fingerprint is unchanged", async () => {
    const s = setup();
    s.details.set(5, detail(5));
    s.prints.set(5, print(5));
    const { link } = await s.service.linkSet("p1", "s1", ref(5));
    await s.service.watchSet("p1", { linkId: link.id, watching: true });
    const swept = vi.fn();
    s.service.onSwept = swept;
    s.advance(OBSERVED_LEASE_MS + 1);
    await s.service.sweep.tick();
    await s.service.checksRerun("p1", ref(5), { failed: true });
    const rerun = detail(5, {
      checkRuns: [{ id: "c1", name: "lint", required: false, status: "running" }],
    });
    s.details.set(5, rerun);
    s.advance(ACTIVE_CADENCE_MS);
    await s.service.sweep.tick();
    expect(swept).toHaveBeenLastCalledWith(
      ref(5),
      expect.objectContaining({ checkRuns: rerun.checkRuns }),
      activity,
    );
  });

  it("announces a linked pull request's current state on the first tick", async () => {
    const s = setup();
    s.details.set(6, detail(6));
    s.prints.set(6, print(6));
    await s.service.linkSet("p1", "s1", ref(6));
    s.advance(OBSERVED_LEASE_MS + 1);
    await s.service.sweep.tick();
    expect(s.service.refreshSnapshot("p1").changes.at(-1)).toMatchObject({
      reason: "poll",
      parts: ["snapshot", "detail", "checks"],
    });
  });

  it("polls a pull request that is only linked every five minutes", async () => {
    const s = setup();
    s.details.set(4, detail(4));
    s.prints.set(4, print(4));
    await s.service.linkSet("p1", "s1", ref(4));
    s.clock.now += OBSERVED_LEASE_MS + 1;
    await s.service.sweep.tick();
    s.provider.fingerprints.mockClear();
    s.clock.now += WATCHED_QUIET_CADENCE_MS;
    await s.service.sweep.tick();
    expect(s.provider.fingerprints).not.toHaveBeenCalled();
    s.clock.now += LINKED_CADENCE_MS;
    await s.service.sweep.tick();
    expect(s.provider.fingerprints).toHaveBeenCalledTimes(1);
  });

  it("reports a watched pull request the poll cannot read", async () => {
    const s = setup();
    s.details.set(6, detail(6));
    const { link } = await s.service.linkSet("p1", "s1", ref(6));
    await s.service.watchSet("p1", { linkId: link.id, watching: true });
    const failed = vi.fn();
    s.service.onSweepFailed = failed;
    s.provider.fingerprints.mockRejectedValueOnce(
      pullRequestError("NETWORK", "GitHub could not be reached"),
    );
    await s.service.sweep.tick();
    expect(failed).toHaveBeenCalledWith(
      ref(6),
      "PULL_REQUEST_NETWORK: GitHub could not be reached",
    );
  });
});

describe("pull request creation from a session", () => {
  const git = (remotes: { origin?: string; upstream?: string }, base: string | null = "main") =>
    ({
      branch: async () => "feature",
      githubRemotes: async () => remotes,
      defaultBranch: vi.fn(async () => base),
      hasCommits: async () => false,
      fullDiff: async () => "",
    }) satisfies PullRequestGit;

  it("targets the origin repository and its default branch", async () => {
    const s = setup({ git: git({ origin: "acme/app" }) });
    expect(await s.service.createTarget("p1", "s1", {})).toEqual({
      checkout: "/repo",
      branch: "feature",
      repo: "acme/app",
      head: "feature",
      base: "main",
    });
    expect(await s.service.createTarget("p1", "s1", { base: "dev", head: "other" })).toMatchObject({
      head: "other",
      base: "dev",
    });
  });

  it("opens a fork's pull request in upstream, headed by the fork owner", async () => {
    const fork = git({ origin: "me/app", upstream: "acme/app" });
    const s = setup({ git: fork });
    expect(await s.service.createTarget("p1", "s1", {})).toMatchObject({
      repo: "acme/app",
      head: "me:feature",
      base: "main",
    });
    expect(fork.defaultBranch).toHaveBeenCalledWith("/repo", "upstream");
  });

  it("asks for base when the remote default is unknown, and refuses a non-GitHub checkout", async () => {
    await expect(
      setup({ git: git({ origin: "acme/app" }, null) }).service.createTarget("p1", "s1", {}),
    ).rejects.toThrow(/pass base/);
    await expect(setup({ git: git({}) }).service.createTarget("p1", "s1", {})).rejects.toThrow(
      /no github.com remote/,
    );
  });

  it("links the created pull request to the session as created", async () => {
    const s = setup();
    s.details.set(9, detail(9));
    const createPullRequest = vi.fn(async () => ({
      ref: ref(9),
      url: "https://github.com/acme/app/pull/9",
      labelError: "PULL_REQUEST_FORBIDDEN: labels",
    }));
    Object.assign(s.provider, { createPullRequest });
    const input = {
      repo: "acme/app",
      title: "T",
      body: "",
      base: "main",
      head: "feature",
    };
    const created = await s.service.create("p1", "s1", input);
    expect(createPullRequest).toHaveBeenCalledWith(input, { mode: "interactive" });
    expect(created.link).toMatchObject({ source: "created", ref: ref(9) });
    expect(created.labelError).toContain("labels");
  });
});

describe("snapshotOf", () => {
  it("keeps only snapshot fields", () => {
    const snapshot: PullRequestSnapshot = snapshotOf(detail(1));
    expect(snapshot).not.toHaveProperty("body");
    expect(snapshot).not.toHaveProperty("checkRuns");
    expect(snapshot.headSha).toBe(HEAD);
  });
});

describe("narrow session membership and read-pool isolation", () => {
  const makeSession = (
    id: string,
    projectId: string,
    cwd: string,
    overrides: Partial<HostSession> = {},
  ): HostSession =>
    ({
      projectId,
      revision: 1,
      status: "idle",
      updatedAt: 1_000,
      session: {
        id,
        cwd,
        title: `Session ${id}`,
        harness: "codex",
        model: "codex:test",
        runtimeMode: "supervised",
        blocks: [],
      },
      ...overrides,
    }) as unknown as HostSession;

  const within = <T>(work: Promise<T>, label: string) =>
    Promise.race([
      work,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`${label} stalled behind writer`)), 2_000),
      ),
    ]);

  function realService(store: HostStore, details: Map<number, PullRequestDetail>) {
    const provider = {
      capabilities: GITHUB_CAPABILITIES,
      snapshots: vi.fn(async (refs: readonly PullRequestRef[]) =>
        refs.map((entry) => {
          const found = details.get(entry.number);
          return found
            ? snapshotOf(found)
            : { ref: entry, error: "PULL_REQUEST_NOT_FOUND: no such pull request" };
        }),
      ),
      detail: vi.fn(async (entry: PullRequestRef) => {
        const found = details.get(entry.number);
        if (!found) throw pullRequestError("NOT_FOUND", "no such pull request");
        return found;
      }),
      activity: vi.fn(async () => activity),
      fingerprints: vi.fn(async () => []),
      quota: () => ({ resources: [] }),
    };
    const storage = new PullRequestStorage(store);
    const sessionSpy = vi.fn((id: string) => store.session(id));
    const service = new PullRequestService({
      provider: provider as unknown as PullRequestProvider,
      storage,
      archive: { record: vi.fn(async () => undefined), forget: vi.fn(async () => undefined) },
      projects: {
        project: (id) => store.project(id),
        resolveWorktree: async (_root, requested) => String(requested),
      },
      // Mirrors host/server/projects.ts wiring: no custom membership callback supplied.
      sessions: { session: sessionSpy },
      streamId: "real-stream",
    });
    services.push(service);
    return { service, storage, sessionSpy };
  }

  it("serves read-only links on a cold store without waiting on the writer or reading full snapshots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-pr-reads-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "host.db");
    const details = new Map<number, PullRequestDetail>([[1, detail(1)]]);

    const seedStore = new HostStore(dbPath);
    stores.push(seedStore);
    await seedStore.ready;
    const p1 = await seedStore.addProject(join(dir, "p1"), "P1");
    const p2 = await seedStore.addProject(join(dir, "p2"), "P2");
    await seedStore.save(makeSession("s1", p1.id, p1.cwd), { type: "created" });
    await seedStore.save(makeSession("s2", p2.id, p2.cwd), { type: "created" });
    const seed = realService(seedStore, details);
    await seed.service.linkSet(p1.id, "s1", ref(1), "user");
    await seed.service.cache.flush();
    await seed.service.close();
    await seedStore.close();

    // Reopen on disk so the session cache and PR read cache are both genuinely cold.
    const coldStore = new HostStore(dbPath);
    stores.push(coldStore);
    await coldStore.ready;
    const cold = realService(coldStore, details);
    await cold.storage.ready();

    const preparedSql: string[] = [];
    const origPrepare = coldStore.db.prepare.bind(coldStore.db);
    vi.spyOn(coldStore.db, "prepare").mockImplementation((sql: string) => {
      preparedSql.push(sql);
      return origPrepare(sql);
    });

    let writerScopes = 0;
    const origScope = coldStore.db.scope.bind(coldStore.db);
    vi.spyOn(coldStore.db, "scope").mockImplementation((...args) => {
      if (!coldStore.db.ownsScope) writerScopes += 1;
      return origScope(...args);
    });

    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held = coldStore.db.storeScope(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    writerScopes = 0;
    preparedSql.length = 0;

    try {
      const [listed, legacy, target] = await within(
        Promise.all([
          cold.service.listLinks(p1.id, "s1"),
          cold.service.legacyLinked(p1.id, "s1"),
          cold.service.sessionTarget(p1.id, "s1", {
            url: "https://github.com/acme/app/pull/1",
          }),
        ]),
        "read-only PR queries beside open writer",
      );
      expect(listed.links).toHaveLength(1);
      expect(listed.links[0]!.snapshot?.ref).toEqual(ref(1));
      expect(legacy.watches).toHaveLength(1);
      expect(legacy.watches[0]!.number).toBe(1);
      expect(target).toEqual(ref(1));

      await expect(
        within(cold.service.listLinks(p1.id, "s2"), "cross-project refusal"),
      ).rejects.toThrow("Session belongs to another project.");
      await expect(
        within(cold.service.listLinks(p1.id, "missing"), "missing session refusal"),
      ).rejects.toThrow("Session not found on this machine");
    } finally {
      release.resolve();
      await held;
    }

    expect(cold.sessionSpy).not.toHaveBeenCalled();
    expect(writerScopes).toBe(0);
    expect(preparedSql.some((sql) => /\bFROM\s+sessions\b/i.test(sql))).toBe(false);
    expect(preparedSql.some((sql) => /\bFROM\s+session_state\b/i.test(sql))).toBe(true);
  });

  it("preserves committed pending, in-flight flushing, and transaction isolation semantics", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-pr-tx-"));
    tempDirs.push(dir);
    const store = new HostStore(join(dir, "host.db"));
    stores.push(store);
    await store.ready;
    const p1 = await store.addProject(join(dir, "p1"), "P1");
    const p2 = await store.addProject(join(dir, "p2"), "P2");
    const s1 = makeSession("s1", p1.id, p1.cwd);
    await store.save(s1, { type: "created" });

    const { service, storage, sessionSpy } = realService(store, new Map([[1, detail(1)]]));
    await storage.ready();

    // Deferred pending write in memory is visible to narrow membership reads.
    const s1Deferred = makeSession("s1", p1.id, p1.cwd, { revision: 2, updatedAt: 2_000 });
    await store.save(s1Deferred, { type: "delta" }, { deferred: true });
    expect((await service.listLinks(p1.id, "s1")).links).toEqual([]);
    expect(sessionSpy).not.toHaveBeenCalled();

    // In-flight flush (moved from pending -> flushing) remains visible while writer flushes.
    const flushEntered = Promise.withResolvers<void>();
    const flushRelease = Promise.withResolvers<void>();
    const target = store as unknown as { writeJournal(...args: unknown[]): Promise<void> };
    const origWriteJournal = target.writeJournal.bind(store);
    target.writeJournal = async (...args: unknown[]) => {
      flushEntered.resolve();
      await flushRelease.promise;
      return origWriteJournal(...args);
    };
    const flushing = store.flushAll();
    await flushEntered.promise;
    try {
      expect((await within(service.listLinks(p1.id, "s1"), "in-flight flush read")).links).toEqual(
        [],
      );
    } finally {
      flushRelease.resolve();
      await flushing;
      target.writeJournal = origWriteJournal;
    }

    // Open transaction: external reads never see uncommitted create/move; writer scope sees its own.
    const txEntered = Promise.withResolvers<void>();
    const txRelease = Promise.withResolvers<void>();
    const tx = store.transaction(async () => {
      await store.save(makeSession("sNew", p1.id, p1.cwd), { type: "created" });
      await store.save(makeSession("s1", p2.id, p2.cwd, { revision: 3, updatedAt: 3_000 }), {
        type: "moved",
      });
      // Inside the same writer transaction, reads see the transaction's own uncommitted writes.
      expect((await service.listLinks(p1.id, "sNew")).links).toEqual([]);
      expect((await service.listLinks(p2.id, "s1")).links).toEqual([]);
      txEntered.resolve();
      await txRelease.promise;
    });
    await txEntered.promise;
    // A mutation submitted during a move must follow the commit, unlike a read.
    const mutation = service.legacyUnlink(p1.id, "s1", "missing").then(
      () => "accepted",
      (error: Error) => error.message,
    );
    try {
      await expect(
        within(service.listLinks(p1.id, "sNew"), "uncommitted session hidden"),
      ).rejects.toThrow("Session not found on this machine");
      expect(
        (await within(service.listLinks(p1.id, "s1"), "pre-tx membership kept")).links,
      ).toEqual([]);
      await expect(
        within(service.listLinks(p2.id, "s1"), "uncommitted move hidden"),
      ).rejects.toThrow("Session belongs to another project.");
    } finally {
      txRelease.resolve();
      await tx;
    }

    // After commit, the new session and moved project membership are visible.
    expect(await mutation).toBe("Session belongs to another project.");
    expect((await service.listLinks(p1.id, "sNew")).links).toEqual([]);
    expect((await service.listLinks(p2.id, "s1")).links).toEqual([]);
    await expect(service.listLinks(p1.id, "s1")).rejects.toThrow(
      "Session belongs to another project.",
    );
    expect(sessionSpy).not.toHaveBeenCalled();
  });

  it("enforces host authority fencing and request authorization on narrow membership reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-pr-auth-"));
    tempDirs.push(dir);
    const store = new HostStore(join(dir, "host.db"));
    stores.push(store);
    await store.ready;
    const p1 = await store.addProject(join(dir, "p1"), "P1");
    await store.db
      .prepare("INSERT INTO host_authority_heads VALUES (?, ?, ?, ?, ?)")
      .run(store.environmentId, "fenced", 1, "mig-1", "host-active");
    const fenced = makeSession("fenced", p1.id, p1.cwd, { authorityGeneration: 1 });
    await store.save(fenced, { type: "created" });

    const { service, storage, sessionSpy } = realService(store, new Map([[1, detail(1)]]));
    await storage.ready();

    // Matching generation succeeds without loading full snapshot.
    expect((await service.listLinks(p1.id, "fenced")).links).toEqual([]);

    // Request authorization guard still applies even when the session is buffered in pending.
    await store.save(
      makeSession("fenced", p1.id, p1.cwd, {
        revision: 2,
        updatedAt: 2_000,
        authorityGeneration: 1,
      }),
      { type: "delta" },
      { deferred: true },
    );
    await expect(
      store.db.withAuthorization(
        () => false,
        () => service.listLinks(p1.id, "fenced"),
      ),
    ).rejects.toBeInstanceOf(RequestAuthorizationError);

    // Advancing the authority head fences both pending and stored narrow membership reads.
    await store.db
      .prepare("UPDATE host_authority_heads SET generation=2 WHERE session_id='fenced'")
      .run();
    await expect(service.listLinks(p1.id, "fenced")).rejects.toBeInstanceOf(
      HostAuthorityFenceError,
    );

    // Clear pending by closing/reopening and verify stored summary generation is also fenced.
    // Closing rejects because the fenced deferred write cannot flush; that is expected.
    await service.close();
    stores.splice(stores.indexOf(store), 1);
    await expect(store.close()).rejects.toBeInstanceOf(HostAuthorityFenceError);
    const reopened = new HostStore(join(dir, "host.db"));
    stores.push(reopened);
    await reopened.ready;
    const afterReopen = realService(reopened, new Map([[1, detail(1)]]));
    await afterReopen.storage.ready();
    await expect(afterReopen.service.listLinks(p1.id, "fenced")).rejects.toBeInstanceOf(
      HostAuthorityFenceError,
    );
    expect(sessionSpy).not.toHaveBeenCalled();
    expect(afterReopen.sessionSpy).not.toHaveBeenCalled();
  });
});

describe("stale-while-revalidate snapshot and branch reads", () => {
  it("cancels background GitHub work on shutdown", async () => {
    const s = setup();
    s.details.set(1, detail(1));
    await s.service.snapshots("p1", [ref(1)]);
    s.advance(60_000);
    const gate = Promise.withResolvers<never[]>();
    let signal: AbortSignal | undefined;
    s.provider.snapshots.mockImplementationOnce(async (_refs, options) => {
      signal = options?.signal;
      signal?.addEventListener("abort", () => gate.resolve([]), { once: true });
      return gate.promise;
    });
    await s.service.snapshots("p1", [ref(1)]);
    const closing = s.service.close();
    try {
      expect(signal?.aborted).toBe(true);
    } finally {
      gate.resolve([]);
      await closing;
    }
  });

  it("returns stale snapshots immediately and coalesces one background refresh respecting fresh reads", async () => {
    const s = setup();
    s.details.set(1, detail(1, { title: "v1" }));
    const first = await s.service.snapshots("p1", [ref(1)]);
    expect(first.snapshots[0]).toMatchObject({ title: "v1" });
    expect("stale" in first.snapshots[0]!).toBe(false);

    // Expire snapshot TTL while still within STALE_FALLBACK_MS.
    s.advance(60_000);
    s.details.set(1, detail(1, { title: "v2" }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prevSnapshots = s.provider.snapshots.getMockImplementation()!;
    s.provider.snapshots.mockImplementationOnce(async (refs, options) => {
      expect(options).toMatchObject({ mode: "background" });
      await gate;
      return await prevSnapshots(refs, options);
    });

    const staleA = await s.service.snapshots("p1", [ref(1)]);
    const staleB = await s.service.snapshots("p1", [ref(1)]);
    expect(staleA.snapshots[0]).toMatchObject({ title: "v1", stale: true });
    expect(staleB.snapshots[0]).toMatchObject({ title: "v1", stale: true });
    await vi.waitFor(() => expect(s.provider.snapshots).toHaveBeenCalledTimes(2));

    release();
    await vi.waitFor(async () => {
      const updated = await s.service.snapshots("p1", [ref(1)]);
      expect(updated.snapshots[0]).toMatchObject({ title: "v2" });
      expect("stale" in updated.snapshots[0]!).toBe(false);
    });
    expect(s.service.refreshSnapshot("p1").changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ref: ref(1), reason: "poll", parts: ["snapshot"] }),
      ]),
    );

    // Explicit fresh read bypasses cache and surfaces errors directly.
    s.provider.snapshots.mockRejectedValueOnce(new Error("PULL_REQUEST_NETWORK: offline"));
    const failed = await s.service.snapshots("p1", [ref(1)], true);
    expect(failed.snapshots[0]).toEqual({
      ref: ref(1),
      error: "PULL_REQUEST_NETWORK: offline",
    });
  });

  it("backs off failed background snapshot refreshes and surfaces errors past the stale window", async () => {
    const s = setup();
    s.details.set(1, detail(1, { title: "v1" }));
    await s.service.snapshots("p1", [ref(1)]);
    s.advance(60_000);
    s.provider.snapshots.mockRejectedValueOnce(new Error("PULL_REQUEST_NETWORK: down"));
    const stale = await s.service.snapshots("p1", [ref(1)]);
    expect(stale.snapshots[0]).toMatchObject({ title: "v1", stale: true });
    await vi.waitFor(() => expect(s.provider.snapshots).toHaveBeenCalledTimes(2));
    // Repeated stale read within backoff window does not retry GitHub immediately.
    await s.service.snapshots("p1", [ref(1)]);
    expect(s.provider.snapshots).toHaveBeenCalledTimes(2);
    // Past the 10-minute stale window, blocking read surfaces the real error.
    s.advance(10 * 60_000);
    s.provider.snapshots.mockRejectedValueOnce(new Error("PULL_REQUEST_NETWORK: still down"));
    const failed = await s.service.snapshots("p1", [ref(1)]);
    expect(failed.snapshots[0]).toEqual({
      ref: ref(1),
      error: "PULL_REQUEST_NETWORK: still down",
    });
  });

  it("does not trust expired snapshots during link validation", async () => {
    const s = setup();
    s.details.set(1, detail(1, { title: "v1" }));
    await s.service.snapshots("p1", [ref(1)]);
    s.advance(60_000);
    s.details.delete(1);
    await expect(s.service.linkSet("p1", "s1", ref(1))).rejects.toThrow("PULL_REQUEST_NOT_FOUND");
  });

  it("returns stale forBranch snapshots immediately and refreshes open PRs via snapshots", async () => {
    const git: PullRequestGit = {
      branch: async () => "feature",
      githubRemotes: async () => ({ origin: "acme/app" }),
      hasCommits: async () => false,
      fullDiff: async () => "",
    };
    const s = setup({ git });
    s.details.set(1, detail(1, { title: "before" }));
    expect((await s.service.forBranch("p1", "/repo-wt")).snapshot).toMatchObject({
      title: "before",
    });
    expect(s.provider.forBranch).toHaveBeenCalledTimes(1);

    s.advance(60_000);
    s.details.set(1, detail(1, { title: "after" }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prevSnapshots = s.provider.snapshots.getMockImplementation()!;
    s.provider.snapshots.mockImplementationOnce(async (refs, options) => {
      expect(options).toMatchObject({ mode: "background" });
      await gate;
      return await prevSnapshots(refs, options);
    });
    const stale = await s.service.forBranch("p1", "/repo-wt");
    expect(stale.snapshot).toMatchObject({ title: "before", stale: true });
    await vi.waitFor(() => expect(s.provider.snapshots).toHaveBeenCalledTimes(1));
    expect(s.provider.forBranch).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(async () => {
      const fresh = await s.service.forBranch("p1", "/repo-wt");
      expect(fresh.snapshot).toMatchObject({ title: "after" });
      expect("stale" in fresh.snapshot!).toBe(false);
    });
  });

  it("moves a branch to its new origin and notifies readers of the prior ref", async () => {
    let origin = "acme/app";
    const s = setup({
      git: {
        branch: async () => "feature",
        githubRemotes: async () => ({ origin }),
        hasCommits: async () => false,
        fullDiff: async () => "",
      },
    });
    s.details.set(1, detail(1));
    await s.service.forBranch("p1", "/repo-wt");
    s.advance(60_000);
    origin = "new/repo";
    const replacement = ref(2, origin);
    s.provider.forBranch.mockResolvedValueOnce(snapshotOf(detail(2, { ref: replacement })));
    expect((await s.service.forBranch("p1", "/repo-wt")).snapshot).toMatchObject({
      ref: ref(1),
      stale: true,
    });
    await vi.waitFor(async () => {
      expect((await s.service.forBranch("p1", "/repo-wt")).snapshot?.ref).toEqual(replacement);
    });
    expect(s.service.refreshSnapshot("p1").changes.map((change) => change.ref)).toContainEqual(
      ref(1),
    );
  });

  it("marks expired cached snapshots stale when listing links", async () => {
    const s = setup();
    s.details.set(1, detail(1, { title: "v1" }));
    await s.service.linkSet("p1", "s1", ref(1), "user");
    s.advance(60_000);
    const listed = await s.service.listLinks("p1");
    expect(listed.links[0]?.snapshot).toMatchObject({ title: "v1", stale: true });
  });
});
