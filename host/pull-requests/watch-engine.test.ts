import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionMessageAuthorSchema } from "../../src/shared/model/host-contracts/message-author";
import {
  PrWatchMessageAuthorSchema,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestRef,
} from "../../src/shared/model/host-contracts/pull-requests";
import { HostStore } from "../store";
import { GITHUB_CAPABILITIES } from "./github/github-provider";
import type { PullRequestProvider } from "./provider";
import { PullRequestService, snapshotOf } from "./pull-request-service";
import { PullRequestStorage } from "./pull-request-storage";
import { UNREADABLE_FAILURES } from "./watch-evaluate";
import { PullRequestWatchEngine, ranOwnEndIn, type WatchSessionState } from "./watch-engine";

const HEAD = "a".repeat(40);
const NOW = Date.parse("2026-12-09T10:00:00Z");
const ref = (number: number): PullRequestRef => ({ host: "github.com", repo: "acme/app", number });
const check = (name: string, status: PullRequestCheck["status"]): PullRequestCheck => ({
  id: `check:${name}`,
  name,
  required: true,
  status,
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
      state: "pending",
      total: 1,
      running: 1,
      passed: 0,
      failed: 0,
      awaitingApproval: 0,
      requiredTotal: 1,
      failing: [],
    },
    observedAt: 1,
    body: "",
    createdAt: "2026-12-09T09:00:00Z",
    labels: [],
    reviewers: [],
    checkRuns: [check("test", "running")],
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

const stores: HostStore[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const store of stores.splice(0)) await store.close();
});

function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  const details = new Map<number, PullRequestDetail>([
    [1, detail(1)],
    [2, detail(2)],
  ]);
  const provider = {
    capabilities: GITHUB_CAPABILITIES,
    snapshots: vi.fn(async (refs: readonly PullRequestRef[]) =>
      refs.map((entry) => snapshotOf(details.get(entry.number)!)),
    ),
    detail: vi.fn(async (entry: PullRequestRef) => details.get(entry.number)!),
    activity: vi.fn(async () => activity),
    fingerprints: vi.fn(async () => []),
    quota: () => ({ resources: [] }),
  };
  const service = new PullRequestService({
    provider: provider as unknown as PullRequestProvider,
    storage: new PullRequestStorage(store),
    archive: { record: vi.fn(async () => undefined), forget: vi.fn(async () => undefined) },
    projects: { project: async () => ({ cwd: "/repo" }), resolveWorktree: async (root) => root },
    sessions: {
      session: async () => ({ projectId: "p1", session: { cwd: "/repo", worktreeCwd: "" } }),
      membership: async () => ({ projectId: "p1" }),
    },
    now: () => NOW,
    streamId: "stream",
  });
  const states = new Map<string, WatchSessionState | undefined>([
    ["s1", { status: "idle", archived: false, delegated: false }],
    ["s2", { status: "idle", archived: false, delegated: false }],
  ]);
  const sent: { author: unknown; command: Record<string, unknown> }[] = [];
  let currentAuthor: unknown;
  const engineHost = {
    withMessageAuthor: vi.fn(async (author: unknown, work: () => Promise<unknown>) => {
      currentAuthor = author;
      try {
        return await work();
      } finally {
        currentAuthor = undefined;
      }
    }),
    command: vi.fn(async (command: Record<string, unknown>) => {
      sent.push({ author: currentAuthor, command });
      return {} as never;
    }),
  };
  const ranOwnEnd = vi.fn(async () => false);
  const clock = { now: NOW };
  const engine = new PullRequestWatchEngine({
    service,
    engine: engineHost as never,
    sessions: { state: async (id) => states.get(id), ranOwnEnd },
    now: () => clock.now,
  });
  closers.push(
    () => engine.close(),
    () => service.close(),
  );
  const watch = async (sessionId: string, number: number, until?: "checks" | "merged") => {
    const { link } = await service.linkSet("p1", sessionId, ref(number), "agent");
    return (
      await service.watchSet("p1", {
        linkId: link.id,
        watching: true,
        startedBy: "agent",
        ...(until ? { until } : {}),
      })
    ).link;
  };
  const sweep = (number: number, overrides: Partial<PullRequestDetail> = {}) =>
    service.onSwept!(ref(number), detail(number, overrides), activity);
  return { service, engine, engineHost, sent, states, watch, sweep, clock, ranOwnEnd, details };
}

describe("watch engine", () => {
  it("records the baseline, then wakes the session once with a structured author", async () => {
    const s = setup();
    const link = await s.watch("s1", 1);
    await s.sweep(1);
    expect(s.sent).toEqual([]);
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    expect(s.sent).toHaveLength(1);
    const [{ author, command }] = s.sent;
    expect(command).toMatchObject({ type: "send", sessionId: "s1" });
    expect(command.commandId).toMatch(/^pr-watch:s1:[0-9a-f]{32}$/);
    expect(command.text).toContain("which Bycoda is watching for you");
    expect(command.text).toContain("pullRequests.unwatch");
    // The structured author rides only on the transcript block (open JSON); without its wake
    // part it is still the released author that strict clients parse.
    expect(PrWatchMessageAuthorSchema.safeParse(author).success).toBe(true);
    const released = { ...(author as Record<string, unknown>) };
    delete released.pullRequests;
    expect(SessionMessageAuthorSchema.safeParse(released).success).toBe(true);
    expect(SessionMessageAuthorSchema.safeParse(author).success).toBe(false);
    expect(author).toMatchObject({
      kind: "automation",
      id: link.id,
      name: "PR watch",
      reason: "pr-watch",
      pullRequests: [
        {
          version: 1,
          linkId: link.id,
          outcome: "failed",
          summary: "#1: failed · test",
          headSha: HEAD,
          events: [{ kind: "checks-failed", failed: [{ name: "test" }] }],
        },
      ],
    });
    const stored = await s.service.links.get(link.id);
    expect(stored?.watch?.pending).toBeUndefined();
    const notices = s.service.refreshSnapshot("p1").notices;
    expect(notices.at(-1)).toMatchObject({ sessionId: "s1", notification: { linkId: link.id } });
    // The same state again tells nothing.
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    expect(s.sent).toHaveLength(1);
  });

  it("holds the wake while the session runs and sends it once it is idle", async () => {
    const s = setup();
    await s.watch("s1", 1);
    await s.sweep(1);
    s.states.set("s1", { status: "running", archived: false, delegated: false });
    await s.sweep(1, { checkRuns: [check("test", "success")] });
    expect(s.sent).toEqual([]);
    s.states.set("s1", { status: "idle", archived: false, delegated: false });
    await s.engine.deliverAll();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.author).toMatchObject({
      pullRequests: [{ outcome: "completed", summary: "#1: required checks passed" }],
    });
  });

  it("retries a failed send with the same command id", async () => {
    const s = setup();
    const link = await s.watch("s1", 1);
    await s.sweep(1);
    s.engineHost.command.mockRejectedValueOnce(new Error("busy"));
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    expect((await s.service.links.get(link.id))?.watch).toMatchObject({ lastError: "busy" });
    await s.engine.deliverAll();
    const ids = s.engineHost.command.mock.calls.map(([command]) => command.commandId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect((await s.service.links.get(link.id))?.watch?.pending).toBeUndefined();
  });

  it("sends every pull request of one session in one message", async () => {
    const s = setup();
    await s.watch("s1", 1);
    await s.watch("s1", 2);
    await s.sweep(1);
    await s.sweep(2);
    s.states.set("s1", { status: "running", archived: false, delegated: false });
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    await s.sweep(2, { mergeability: "conflicting" });
    s.states.set("s1", { status: "idle", archived: false, delegated: false });
    await s.engine.deliverAll();
    expect(s.sent).toHaveLength(1);
    const author = s.sent[0]!.author as { pullRequests: { summary: string }[] };
    expect(author.pullRequests.map((entry) => entry.summary)).toEqual([
      "#1: failed · test",
      "#2: merge conflicts",
    ]);
    expect(s.sent[0]!.command.text).toMatch(/#1 [\s\S]*#2 /);
  });

  it("ends with a final wake on merge", async () => {
    const s = setup();
    const first = await s.watch("s1", 1);
    await s.sweep(1);
    await s.sweep(1, { state: "merged" });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.author).toMatchObject({
      pullRequests: [{ summary: "#1: merged, stopped watching", stopped: "merged" }],
    });
    expect(await s.service.links.get(first.id)).toMatchObject({
      endedWatch: { reason: "merged" },
    });
  });

  it("on the owner's merge wakes merged watches and ends checks watches with a notice", async () => {
    const s = setup();
    const waiting = await s.watch("s1", 2, "merged");
    const checks = await s.watch("s2", 2);
    await s.sweep(2);
    const noticesBefore = s.service.refreshSnapshot("p1").notices.length;
    s.service.markOwnEnd(ref(2));
    await s.sweep(2, { state: "closed" });
    // Only the session waiting for the end gets a turn.
    expect(s.sent.map(({ command }) => command.sessionId)).toEqual(["s1"]);
    expect(s.sent[0]!.author).toMatchObject({ pullRequests: [{ stopped: "closed" }] });
    expect((await s.service.links.get(waiting.id))?.endedWatch?.reason).toBe("closed");
    const ended = await s.service.links.get(checks.id);
    expect(ended?.watch).toBeUndefined();
    expect(ended?.endedWatch?.reason).toBe("closed");
    // The checks watch's session still sees it, as a notice without a wake.
    const notices = s.service.refreshSnapshot("p1").notices.slice(noticesBefore);
    expect(notices.find((notice) => notice.sessionId === "s2")).toMatchObject({
      notification: {
        linkId: checks.id,
        summary: "#2: closed, stopped watching",
        events: [{ kind: "closed" }],
        stopped: "closed",
      },
    });
  });

  it("asks the session's own shell run before waking on a merge", async () => {
    const s = setup();
    await s.watch("s1", 1);
    await s.sweep(1);
    s.ranOwnEnd.mockResolvedValueOnce(true);
    await s.sweep(1, { state: "closed" });
    expect(s.ranOwnEnd).toHaveBeenCalledWith("s1", ref(1));
    expect(s.sent).toEqual([]);
  });

  it("ends watches of archived sessions and drops links of deleted ones", async () => {
    const s = setup();
    const archived = await s.watch("s1", 1);
    const deleted = await s.watch("s2", 1);
    s.states.set("s1", { status: "idle", archived: true, delegated: false });
    s.states.set("s2", undefined);
    await s.sweep(1);
    expect((await s.service.links.get(archived.id))?.endedWatch?.reason).toBe("archived");
    expect(await s.service.links.get(deleted.id)).toBeUndefined();
    expect(s.sent).toEqual([]);
  });

  it("ends as unreadable after repeated read failures with one final wake", async () => {
    const s = setup();
    const link = await s.watch("s1", 1);
    for (let index = 0; index < UNREADABLE_FAILURES; index += 1)
      await s.service.onSweepFailed!(ref(1), "PULL_REQUEST_NOT_FOUND: gone");
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.author).toMatchObject({
      pullRequests: [{ stopped: "unreadable", events: [{ kind: "unreadable" }] }],
    });
    expect((await s.service.links.get(link.id))?.endedWatch?.reason).toBe("unreadable");
  });

  it("reopens checks after a rerun so a new result is told", async () => {
    const s = setup();
    await s.watch("s1", 1);
    await s.sweep(1);
    await s.sweep(1, { checkRuns: [check("test", "success")] });
    expect(s.sent).toHaveLength(1);
    await s.service.onReopen!(ref(1), "rerun");
    await s.sweep(1, { checkRuns: [check("test", "success")] });
    expect(s.sent).toHaveLength(2);
  });

  it("keeps the session list's newest link and holding wake sources", async () => {
    const s = setup();
    const onChange = vi.fn();
    s.engine.onChange = onChange;
    expect(s.engine.sessionPullRequests("p1").size).toBe(0);
    await s.engine.indexed();
    const link = await s.watch("s1", 1, "merged");
    await s.engine.indexed();
    expect(onChange).toHaveBeenCalled();
    const decoration = s.engine.sessionPullRequests("p1").get("s1");
    expect(decoration?.wakeSources).toEqual([
      { kind: "pull-request", label: "acme/app#1", since: NOW },
    ]);
    expect(decoration?.linked).toEqual({ repo: "acme/app", number: 1, url: link.url });
    expect(decoration).not.toHaveProperty("pullRequests");
    await s.service.watchSet("p1", { linkId: link.id, watching: false });
    await s.engine.indexed();
    const after = s.engine.sessionPullRequests("p1").get("s1");
    expect(after?.wakeSources).toEqual([]);
    expect(after?.linked).toEqual({ repo: "acme/app", number: 1, url: link.url });
  });

  it("refuses delegated and foreign sessions", async () => {
    const s = setup();
    s.states.set("child", { status: "idle", archived: false, delegated: true });
    await expect(s.engine.assertCanWatch("child")).rejects.toThrow("Report the pull request URL");
    await expect(s.engine.assertCanWatch("nowhere")).rejects.toThrow("not hosted by this Host");
    await expect(s.engine.assertCanWatch("s1")).resolves.toBeUndefined();
  });

  it("refuses a delegated session's watch in the service, whichever client asks", async () => {
    const s = setup();
    s.states.set("child", { status: "idle", archived: false, delegated: true });
    const { link } = await s.service.linkSet("p1", "child", ref(1), "agent");
    await expect(s.service.watchSet("p1", { linkId: link.id, watching: true })).rejects.toThrow(
      "Report the pull request URL",
    );
    await expect(s.service.legacyLink("p1", "child", { url: link.url })).rejects.toThrow(
      "Report the pull request URL",
    );
    expect((await s.service.links.get(link.id))?.watch).toBeUndefined();
  });

  it("stops a watch whose session became delegated instead of waking it", async () => {
    const s = setup();
    const link = await s.watch("s1", 1);
    await s.sweep(1);
    s.states.set("s1", { status: "running", archived: false, delegated: false });
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    s.states.set("s1", { status: "idle", archived: false, delegated: true });
    await s.engine.deliverAll();
    expect(s.sent).toEqual([]);
    expect((await s.service.links.get(link.id))?.endedWatch?.reason).toBe("stopped");
  });

  it("ends a waiting wake quietly once its session is archived or deleted", async () => {
    const s = setup();
    const archived = await s.watch("s1", 1);
    const deleted = await s.watch("s2", 1);
    await s.sweep(1);
    s.states.set("s1", { status: "running", archived: false, delegated: false });
    s.states.set("s2", { status: "running", archived: false, delegated: false });
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    s.states.set("s1", { status: "idle", archived: true, delegated: false });
    s.states.set("s2", undefined);
    await s.engine.deliverAll();
    expect(s.sent).toEqual([]);
    expect((await s.service.links.get(archived.id))?.endedWatch?.reason).toBe("archived");
    expect(await s.service.links.get(deleted.id)).toBeUndefined();
    // Nothing waits any more, so the next delivery round finds nothing to retry.
    expect((await s.service.links.list()).some((link) => link.watch?.pending)).toBe(false);
  });

  it("forgets a deleted session's links and ends an archived session's watches", async () => {
    const s = setup();
    const kept = await s.watch("s1", 1);
    await s.service.linkSet("p1", "s2", ref(2), "agent");
    await s.service.sessionArchived("s1");
    expect(await s.service.links.get(kept.id)).toMatchObject({
      endedWatch: { reason: "archived" },
    });
    await s.service.sessionDeleted("s2");
    expect(await s.service.links.list({ sessionId: "s2" })).toEqual([]);
  });

  it("counts a wake folded from several comment reads as one comment-only wake", async () => {
    const s = setup();
    const link = await s.watch("s1", 1);
    await s.sweep(1, { checkRuns: [check("test", "success")] });
    await s.engine.deliverAll();
    const sentBefore = s.sent.length;
    s.states.set("s1", { status: "running", archived: false, delegated: false });
    const remark = (id: string, at: string) => ({
      ...activity,
      comments: [
        {
          id,
          kind: "issue-comment" as const,
          author: { login: "alice" },
          body: "Please rename this.",
          createdAt: at,
          url: `https://github.com/acme/app/pull/1#${id}`,
          canEdit: false,
        },
      ],
    });
    const passed = detail(1, { checkRuns: [check("test", "success")] });
    await s.service.onSwept!(ref(1), passed, remark("c1", "2026-12-09T10:05:00Z"));
    await s.service.onSwept!(ref(1), passed, remark("c2", "2026-12-09T10:06:00Z"));
    s.states.set("s1", { status: "idle", archived: false, delegated: false });
    await s.engine.deliverAll();
    expect(s.sent).toHaveLength(sentBefore + 1);
    expect((await s.service.links.get(link.id))?.watch?.commentWakes).toBe(1);
  });

  it("gives a repeated wake (fail, rerun, the same fail) a new command id", async () => {
    const s = setup();
    await s.watch("s1", 1);
    await s.sweep(1);
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    await s.sweep(1, { checkRuns: [check("test", "running")] });
    await s.sweep(1, { checkRuns: [check("test", "failure")] });
    const ids = s.sent.map(({ command }) => command.commandId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("keeps one session's own merge from silencing another session's watch", async () => {
    const s = setup();
    const own = await s.watch("s1", 1, "merged");
    const other = await s.watch("s2", 1, "merged");
    await s.sweep(1);
    s.service.markOwnEnd(ref(1), "s1");
    await s.sweep(1, { state: "merged" });
    expect(s.sent.map(({ command }) => command.sessionId)).toEqual(["s2"]);
    expect((await s.service.links.get(own.id))?.endedWatch?.reason).toBe("merged");
    expect((await s.service.links.get(other.id))?.endedWatch?.reason).toBe("merged");
    // The acting session's own end shows no notice either.
    expect(
      s.service.refreshSnapshot("p1").notices.some((notice) => notice.sessionId === "s1"),
    ).toBe(false);
  });
});

describe("own end in the session's shell", () => {
  const tool = (text: string) => ({ role: "tool" as const, text });
  const user = { role: "user" as const, text: "go" };

  it("finds gh pr merge or close for this pull request in the last run only", () => {
    expect(ranOwnEndIn([user, tool("gh pr merge 12 --squash")], 12)).toBe(true);
    expect(ranOwnEndIn([user, tool("gh pr close https://github.com/a/b/pull/12")], 12)).toBe(true);
    expect(ranOwnEndIn([user, tool("gh pr merge --squash --delete-branch")], 12)).toBe(true);
    expect(ranOwnEndIn([user, tool("gh pr merge 13")], 12)).toBe(false);
    expect(ranOwnEndIn([tool("gh pr merge 12"), user, tool("gh pr view 12")], 12)).toBe(false);
    expect(ranOwnEndIn([user, { role: "assistant" as const, text: "gh pr merge 12" }], 12)).toBe(
      false,
    );
  });
});
