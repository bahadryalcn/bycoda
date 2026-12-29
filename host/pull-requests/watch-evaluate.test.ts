import { describe, expect, it } from "vitest";
import {
  PullRequestWatchSchema,
  type PrComment,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestWatch,
  type WatchEvent,
} from "../../src/shared/model/host-contracts/pull-requests";
import { GITHUB_CAPABILITIES } from "./github/github-provider";
import { createWatch, snapshotOf } from "./pull-request-service";
import {
  COMMENT_WAKE_CAP,
  deliveredWake,
  evaluateReadFailure,
  evaluateWatch,
  mergeEvents,
  pendingEnd,
  reopenWatch,
  UNREADABLE_FAILURES,
  wakeOutcome,
  watchHolds,
  withPending,
} from "./watch-evaluate";

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const START = Date.parse("2026-12-09T10:00:00Z");
const MIN = 60_000;

const check = (
  name: string,
  status: PullRequestCheck["status"],
  extra: Partial<PullRequestCheck> = {},
): PullRequestCheck => ({ id: `check:${name}`, name, required: false, status, ...extra });
const req = (name: string, status: PullRequestCheck["status"], extra = {}) =>
  check(name, status, { required: true, ...extra });

function detail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    ref: { host: "github.com", repo: "acme/app", number: 7 },
    url: "https://github.com/acme/app/pull/7",
    title: "Fix",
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
      state: "none",
      total: 0,
      running: 0,
      passed: 0,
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
    checkRuns: [],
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

const activity = (comments: PrComment[] = [], threadComments: PrComment[] = []) =>
  ({
    comments,
    reviewThreads: threadComments.length
      ? [
          {
            id: "t1",
            path: "a.ts",
            line: 1,
            side: "new",
            isResolved: false,
            isOutdated: false,
            comments: threadComments,
            canResolve: true,
          },
        ]
      : [],
    commits: [],
    commentCount: comments.length,
    truncated: false,
  }) satisfies PullRequestActivity;

const comment = (
  id: string,
  at: string,
  login: string,
  body = "Please rename this.",
  extra: Partial<PrComment> = {},
): PrComment => ({
  id,
  kind: "issue-comment",
  author: { login },
  body,
  createdAt: at,
  url: `https://github.com/acme/app/pull/7#${id}`,
  canEdit: false,
  ...extra,
});

/** A watch past its first read, on HEAD, waiting for checks unless told otherwise. */
function settled(patch: Partial<PullRequestWatch> = {}): PullRequestWatch {
  return {
    ...createWatch({ startedAt: START, startedBy: "agent", until: "checks" }),
    baseline: "done",
    headSha: HEAD,
    checksPending: true,
    ...patch,
  };
}

const run = (
  watch: PullRequestWatch,
  overrides: Partial<PullRequestDetail> = {},
  options: {
    comments?: PrComment[];
    threads?: PrComment[];
    now?: number;
    ownEnd?: boolean;
    ownerEnd?: boolean;
  } = {},
) =>
  evaluateWatch({
    watch,
    detail: detail(overrides),
    activity: activity(options.comments, options.threads),
    now: options.now ?? START + MIN,
    ownEnd: options.ownEnd,
    ownerEnd: options.ownerEnd,
  });

const kinds = (events: WatchEvent[]) => events.map((event) => event.kind);

describe("watch evaluation: checks", () => {
  const table: {
    name: string;
    watch?: Partial<PullRequestWatch>;
    checks: PullRequestCheck[];
    events: WatchEvent[];
    pending: boolean;
  }[] = [
    {
      name: "running checks say nothing",
      checks: [req("test", "running"), req("lint", "pending")],
      events: [],
      pending: true,
    },
    {
      name: "a failed gate check wakes while others still run",
      checks: [req("test", "failure", { url: "https://ci/test" }), req("lint", "running")],
      events: [{ kind: "checks-failed", failed: [{ name: "test", url: "https://ci/test" }] }],
      pending: true,
    },
    {
      name: "a cancelled gate check counts as failed",
      checks: [req("test", "cancelled")],
      events: [{ kind: "checks-failed", failed: [{ name: "test" }] }],
      pending: false,
    },
    {
      name: "an already told failure stays quiet",
      watch: { toldFailed: ["check:test"] },
      checks: [req("test", "failure"), req("lint", "running")],
      events: [],
      pending: true,
    },
    {
      name: "the gate settling after a told failure gives the final tally",
      watch: { toldFailed: ["check:test"] },
      checks: [req("test", "failure"), req("lint", "success"), req("e2e", "failure")],
      events: [
        { kind: "checks-finished", passed: 1, failing: [{ name: "test" }, { name: "e2e" }] },
      ],
      pending: false,
    },
    {
      name: "required checks passing wake with required:true and owe running advisory checks",
      checks: [req("test", "success"), check("docs", "running")],
      events: [{ kind: "checks-passed", count: 1, required: true }],
      pending: false,
    },
    {
      name: "without required checks every check is the gate",
      checks: [check("test", "success"), check("lint", "skipped")],
      events: [{ kind: "checks-passed", count: 2, required: false }],
      pending: false,
    },
    {
      name: "an advisory failure never wakes when required checks exist",
      checks: [req("test", "running"), check("docs", "failure")],
      events: [],
      pending: true,
    },
    {
      name: "passed is told once per head",
      watch: { toldPassed: ["check:test"] },
      checks: [req("test", "success")],
      events: [],
      pending: false,
    },
    {
      name: "a workflow waiting for approval is announced and holds checks-passed",
      checks: [req("test", "success"), check("deploy", "action-required", { runId: 5 })],
      events: [{ kind: "checks-awaiting-approval", checks: ["deploy"] }],
      pending: false,
    },
    {
      name: "approval is announced once per head",
      watch: { approvalAnnounced: true },
      checks: [req("test", "running"), check("deploy", "action-required")],
      events: [],
      pending: true,
    },
  ];
  for (const row of table)
    it(row.name, () => {
      const result = run(settled(row.watch), { checkRuns: row.checks });
      expect(result.events).toEqual(row.events);
      expect(result.watch.checksPending).toBe(row.pending);
      expect(result.end).toBeUndefined();
      expect(PullRequestWatchSchema.safeParse(result.watch).success).toBe(true);
    });

  it("sends a second checks-passed when owed advisory checks settle green, then stays quiet", () => {
    const first = run(settled(), { checkRuns: [req("test", "success"), check("docs", "running")] });
    expect(first.watch.owedChecks).toEqual(["check:docs"]);
    const second = run(first.watch, {
      checkRuns: [req("test", "success"), check("docs", "success")],
    });
    expect(second.events).toEqual([{ kind: "checks-passed", count: 2, required: false }]);
    expect(second.watch.owedChecks).toEqual([]);
    const churn = run(second.watch, {
      checkRuns: [req("test", "success"), check("docs", "failure")],
    });
    expect(churn.events).toEqual([]);
  });

  it("drops the owed follow-up when an advisory check fails", () => {
    const first = run(settled(), { checkRuns: [req("test", "success"), check("docs", "running")] });
    const second = run(first.watch, {
      checkRuns: [req("test", "success"), check("docs", "failure")],
    });
    expect(second.events).toEqual([]);
    expect(second.watch.owedChecks).toEqual([]);
  });

  it("tells a told failure again once it reran and failed again", () => {
    const rerunning = run(settled({ toldFailed: ["check:test"] }), {
      checkRuns: [req("test", "running")],
    });
    expect(rerunning.watch.toldFailed).toEqual([]);
    const again = run(rerunning.watch, { checkRuns: [req("test", "failure")] });
    expect(kinds(again.events)).toEqual(["checks-failed"]);
  });

  it("caps the named checks of one event at ten", () => {
    const many = Array.from({ length: 14 }, (_, index) => req(`job-${index}`, "failure"));
    const [event] = run(settled(), { checkRuns: many }).events;
    expect(event?.kind === "checks-failed" && event.failed).toHaveLength(10);
  });
});

describe("watch evaluation: no checks", () => {
  it("waits 15 minutes after a head move for checks, then says none started", () => {
    const moved = run(settled(), { headSha: NEXT, checkRuns: [] }, { now: START });
    expect(moved.events).toEqual([]);
    expect(moved.watch).toMatchObject({ checksPending: true, checksAwaitedSince: START });
    const early = run(moved.watch, { headSha: NEXT }, { now: START + 14 * MIN });
    expect(early.events).toEqual([]);
    const late = run(moved.watch, { headSha: NEXT }, { now: START + 15 * MIN });
    expect(late.events).toEqual([{ kind: "no-checks", minutes: 15 }]);
    expect(late.watch.checksPending).toBe(false);
    expect(late.watch.checksAwaitedSince).toBeUndefined();
    expect(run(late.watch, { headSha: NEXT }, { now: START + 60 * MIN }).events).toEqual([]);
  });

  it("does not start the no-checks clock on a watch's first read", () => {
    const watch = createWatch({ startedAt: START, startedBy: "agent", until: "checks" });
    const first = run(watch, { checkRuns: [] }, { now: START + 30 * MIN });
    expect(first.events).toEqual([]);
    expect(first.watch.checksPending).toBe(false);
  });

  it("forgets the clock once checks appear", () => {
    const result = run(settled({ checksAwaitedSince: START }), {
      checkRuns: [req("test", "running")],
    });
    expect(result.watch.checksAwaitedSince).toBeUndefined();
    expect(result.watch.checksPending).toBe(true);
  });
});

describe("watch evaluation: head move", () => {
  it("resets what was told, waits for checks, and does not wake by itself", () => {
    const watch = settled({
      checksPending: false,
      toldFailed: ["check:test"],
      toldPassed: ["check:x"],
      owedChecks: ["check:docs"],
      approvalAnnounced: true,
      approvalHolds: ["run:1"],
      conflictTold: true,
      behindTold: true,
      commentWakes: 4,
    });
    const result = run(watch, { headSha: NEXT, checkRuns: [req("test", "running")] });
    expect(result.events).toEqual([]);
    expect(result.watch).toMatchObject({
      headSha: NEXT,
      toldFailed: [],
      toldPassed: [],
      owedChecks: [],
      approvalAnnounced: false,
      approvalHolds: [],
      conflictTold: false,
      behindTold: false,
      checksPending: true,
      commentWakes: 0,
    });
  });

  it("tells the same failure again on the new head", () => {
    const watch = settled({ toldFailed: ["check:test"] });
    const result = run(watch, { headSha: NEXT, checkRuns: [req("test", "failure")] });
    expect(kinds(result.events)).toEqual(["checks-failed"]);
  });
});

describe("watch evaluation: baseline", () => {
  const fresh = (checksPending = false) => ({
    ...createWatch({ startedAt: START, startedBy: "agent", until: "checks" }),
    checksPending,
  });

  it("records conflicts, behind, queue removal and failed checks without waking", () => {
    const result = run(fresh(), {
      mergeability: "conflicting",
      mergeState: "behind",
      mergeQueueRemoval: { id: "q1", at: "2026-12-09T09:00:00Z", reason: "CI failed" },
      checkRuns: [req("test", "failure")],
    });
    expect(result.events).toEqual([]);
    expect(result.watch).toMatchObject({
      baseline: "done",
      headSha: HEAD,
      conflictTold: true,
      behindTold: true,
      mergeQueueRemovalId: "q1",
      toldFailed: ["check:test"],
    });
  });

  it("records already passed checks so they are not told", () => {
    const result = run(fresh(), { checkRuns: [req("test", "success")] });
    expect(result.events).toEqual([]);
    expect(result.watch.toldPassed).toEqual(["check:test"]);
    expect(run(result.watch, { checkRuns: [req("test", "success")] }).events).toEqual([]);
  });

  it("wakes on failed checks when checks were pending at the start", () => {
    expect(kinds(run(fresh(true), { checkRuns: [req("test", "failure")] }).events)).toEqual([
      "checks-failed",
    ]);
    // Checks still running on the first read count as pending at the start too.
    expect(
      kinds(run(fresh(), { checkRuns: [req("test", "failure"), req("lint", "running")] }).events),
    ).toEqual(["checks-failed"]);
  });

  it("does not treat the first head as a head move", () => {
    const result = run(fresh(), { checkRuns: [req("test", "running")] });
    expect(result.watch.headSha).toBe(HEAD);
    expect(result.events).toEqual([]);
  });

  it("reports comments posted after the watch started", () => {
    const result = run(
      fresh(),
      {},
      {
        comments: [
          comment("old", "2026-12-09T09:59:00Z", "alice"),
          comment("new", "2026-12-09T10:00:30Z", "alice"),
        ],
      },
    );
    expect(result.events).toEqual([
      {
        kind: "remarks",
        items: [
          {
            id: "new",
            kind: "issue-comment",
            author: "alice",
            snippet: "Please rename this.",
            url: "https://github.com/acme/app/pull/7#new",
          },
        ],
      },
    ]);
  });
});

describe("watch evaluation: state events", () => {
  it("tells conflicts and behind once per head; unknown keeps the prior state", () => {
    const first = run(settled(), { mergeability: "conflicting", mergeState: "behind" });
    expect(kinds(first.events)).toEqual(["conflicting", "needs-rebase"]);
    const unknown = run(first.watch, { mergeability: "unknown", mergeState: "unknown" });
    expect(unknown.events).toEqual([]);
    expect(unknown.watch.conflictTold).toBe(true);
    expect(run(unknown.watch, { mergeability: "conflicting" }).events).toEqual([]);
    expect(
      kinds(run(unknown.watch, { headSha: NEXT, mergeability: "conflicting" }).events),
    ).toEqual(["conflicting"]);
  });

  it("tells a new merge queue removal unless the reason is merged", () => {
    const removed = run(settled(), {
      mergeQueueRemoval: { id: "q2", at: "2026-12-09T10:01:00Z", reason: "Checks failed" },
    });
    expect(removed.events).toEqual([{ kind: "merge-queue-removed", reason: "Checks failed" }]);
    expect(
      run(removed.watch, {
        mergeQueueRemoval: { id: "q2", at: "2026-12-09T10:01:00Z", reason: "Checks failed" },
      }).events,
    ).toEqual([]);
    expect(
      run(settled(), {
        mergeQueueRemoval: { id: "q3", at: "2026-12-09T10:01:00Z", reason: "MERGED" },
      }).events,
    ).toEqual([]);
  });

  it("ends with a final wake on merge and close", () => {
    expect(run(settled(), { state: "merged" })).toMatchObject({
      events: [{ kind: "merged" }],
      end: "merged",
    });
    expect(run(settled(), { state: "closed" })).toMatchObject({
      events: [{ kind: "closed" }],
      end: "closed",
    });
  });

  it("ends silently on Bycoda's own merge or an end older than the watch", () => {
    expect(run(settled(), { state: "merged" }, { ownEnd: true })).toMatchObject({
      events: [],
      end: "merged",
    });
    const fresh = createWatch({ startedAt: START, startedBy: "agent", until: "checks" });
    expect(run(fresh, { state: "closed", closedAt: "2026-12-09T09:00:00Z" })).toMatchObject({
      events: [],
      end: "closed",
    });
    expect(run(fresh, { state: "merged", mergedAt: "2026-12-09T10:00:10Z" })).toMatchObject({
      events: [{ kind: "merged" }],
      end: "merged",
    });
  });

  it("wakes a merged watch on the owner's end, and ends a checks watch with a notice", () => {
    const merged = run(settled({ until: "merged" }), { state: "merged" }, { ownerEnd: true });
    expect(merged).toMatchObject({ events: [{ kind: "merged" }], end: "merged" });
    expect(merged.notice).toBeUndefined();
    expect(run(settled(), { state: "closed" }, { ownerEnd: true })).toMatchObject({
      events: [],
      end: "closed",
      notice: [{ kind: "closed" }],
    });
    // The session's own end stays silent, and an end older than the watch tells nothing.
    const own = run(settled(), { state: "merged" }, { ownEnd: true, ownerEnd: true });
    expect(own).toMatchObject({ events: [], end: "merged" });
    expect(own.notice).toBeUndefined();
    const fresh = createWatch({ startedAt: START, startedBy: "agent", until: "checks" });
    expect(
      run(fresh, { state: "closed", closedAt: "2026-12-09T09:00:00Z" }, { ownerEnd: true }).notice,
    ).toBeUndefined();
  });
});

describe("watch evaluation: remarks", () => {
  it("drops the viewer's own comments, bot acknowledgements and empty commented reviews", () => {
    const result = run(
      settled(),
      {},
      {
        comments: [
          comment("mine", "2026-12-09T10:01:00Z", "ME"),
          comment("ack", "2026-12-09T10:01:00Z", "coderabbitai[bot]", "Review in progress 👀"),
          comment("eyes", "2026-12-09T10:01:00Z", "helper", "👀", {
            author: { login: "helper", bot: true },
          }),
          comment(
            "report",
            "2026-12-09T10:01:00Z",
            "codecov[bot]",
            "Coverage fell by 2%.\nDetails below.",
          ),
          comment("empty", "2026-12-09T10:02:00Z", "bob", "", {
            kind: "review",
            reviewState: "commented",
          }),
          comment("ok", "2026-12-09T10:03:00Z", "bob", "", {
            kind: "review",
            reviewState: "approved",
          }),
        ],
        threads: [
          comment("inline", "2026-12-09T10:04:00Z", "bob", "Nit", {
            kind: "review-comment",
            path: "a.ts",
          }),
        ],
      },
    );
    const [event] = result.events;
    expect(event?.kind === "remarks" && event.items.map((item) => item.id)).toEqual([
      "report",
      "ok",
      "inline",
    ]);
    expect(result.watch.remarksThrough).toBe("2026-12-09T10:04:00.000Z");
    expect(result.watch.remarkIds).toEqual(["inline"]);
  });

  it("reports single-line bot failure comments that include acknowledgement words", () => {
    const comments = [
      comment("ack", "2026-12-09T10:01:00Z", "coderabbitai[bot]", "Review in progress 👀"),
      comment("eyes", "2026-12-09T10:01:00Z", "helper", "👀", {
        author: { login: "helper", bot: true },
      }),
      comment(
        "deploy-fail",
        "2026-12-09T10:02:00Z",
        "vercel[bot]",
        "Deploy preview failed: registry received HTTP 401",
      ),
      comment(
        "review-fail",
        "2026-12-09T10:03:00Z",
        "reviewer-bot",
        "Reviewing failed: missing token for repo",
        { author: { login: "reviewer-bot", bot: true } },
      ),
      comment(
        "ack-link",
        "2026-12-09T10:04:00Z",
        "ci[bot]",
        "Review in progress: https://ci.example.com/runs/42",
      ),
    ];
    const first = run(settled(), {}, { comments });
    expect(first.events).toHaveLength(1);
    const [event] = first.events;
    expect(event?.kind === "remarks" && event.items.map((item) => item.id)).toEqual([
      "deploy-fail",
      "review-fail",
      "ack-link",
    ]);
    expect(run(first.watch, {}, { comments }).events).toEqual([]);
  });

  it("does not hide numeric or #/* bot comments as emoji acknowledgements, while still hiding keycap sequences", () => {
    const comments = [
      comment("keycap", "2026-12-09T10:01:00Z", "helper[bot]", "1️⃣ #️⃣ *️⃣"),
      comment("ack-keycap", "2026-12-09T10:01:00Z", "helper[bot]", "Received 1️⃣"),
      comment("status-500", "2026-12-09T10:02:00Z", "ci[bot]", "500"),
      comment("received-401", "2026-12-09T10:03:00Z", "ci[bot]", "Received 401"),
      comment("hash-issue", "2026-12-09T10:04:00Z", "ci[bot]", "#500"),
      comment("star-only", "2026-12-09T10:05:00Z", "ci[bot]", "*"),
      comment("received-hash", "2026-12-09T10:06:00Z", "ci[bot]", "Received #"),
    ];
    const result = run(settled(), {}, { comments });
    expect(result.events).toHaveLength(1);
    const [event] = result.events;
    expect(event?.kind === "remarks" && event.items.map((item) => item.id)).toEqual([
      "status-500",
      "received-401",
      "hash-issue",
      "star-only",
      "received-hash",
    ]);
  });

  it("reports a comment at the mark only once, by id", () => {
    const watch = settled({ remarksThrough: "2026-12-09T10:05:00.000Z", remarkIds: ["a"] });
    const result = run(
      watch,
      {},
      {
        comments: [
          comment("a", "2026-12-09T10:05:00Z", "alice"),
          comment("b", "2026-12-09T10:05:00Z", "alice"),
        ],
      },
    );
    const [event] = result.events;
    expect(event?.kind === "remarks" && event.items.map((item) => item.id)).toEqual(["b"]);
    expect(result.watch.remarkIds).toEqual(["a", "b"]);
    expect(
      run(result.watch, {}, { comments: [comment("b", "2026-12-09T10:05:00Z", "x")] }).events,
    ).toEqual([]);
  });

  it("cuts snippets to 200 graphemes", () => {
    const [event] = run(
      settled(),
      {},
      { comments: [comment("long", "2026-12-09T10:06:00Z", "alice", "x".repeat(500))] },
    ).events;
    expect(event?.kind === "remarks" && event.items[0]?.snippet).toHaveLength(200);
  });

  it("ends the watch after ten delivered comment-only wakes; any other wake resets the count", () => {
    const at = (minute: number) => `2026-12-09T10:${String(minute).padStart(2, "0")}:00Z`;
    const watch = settled({ checksPending: false, commentWakes: COMMENT_WAKE_CAP - 2 });
    // Reads fold into one waiting wake; evaluations do not count toward the cap.
    const first = run(watch, {}, { comments: [comment("c9", at(10), "alice")] });
    const second = run(
      withPending(first.watch, first.events),
      {},
      {
        comments: [comment("c10", at(11), "alice")],
      },
    );
    expect(second.end).toBeUndefined();
    const ninth = withPending(second.watch, second.events);
    expect(ninth.commentWakes).toBe(COMMENT_WAKE_CAP - 2);
    expect(pendingEnd(ninth)).toBeUndefined();
    const delivered = deliveredWake(ninth);
    expect(delivered).toMatchObject({ commentWakes: COMMENT_WAKE_CAP - 1, wakesDelivered: 1 });
    expect(delivered.pending).toBeUndefined();
    // A wake with any other event resets the count.
    expect(deliveredWake(withPending(delivered, [{ kind: "conflicting" }])).commentWakes).toBe(0);
    // The tenth comment-only wake is the final one.
    const tenth = run(delivered, {}, { comments: [comment("c11", at(12), "alice")] });
    expect(pendingEnd(withPending(tenth.watch, tenth.events))).toBe("comment-cap");
  });
});

describe("read failures", () => {
  it("ends as unreadable after eight failures about the pull request, with one final event", () => {
    let watch = settled();
    for (let index = 1; index < UNREADABLE_FAILURES; index += 1) {
      const result = evaluateReadFailure(watch, "PULL_REQUEST_NOT_FOUND: gone");
      expect(result.events).toEqual([]);
      watch = result.watch;
    }
    const last = evaluateReadFailure(watch, "PULL_REQUEST_NOT_FOUND: gone");
    expect(last).toMatchObject({
      events: [{ kind: "unreadable", detail: "PULL_REQUEST_NOT_FOUND: gone" }],
      end: "unreadable",
    });
  });

  it("never counts rate limits, offline, timeouts or sign-in failures; resets on a good read", () => {
    for (const reason of ["RATE_LIMITED", "NETWORK", "TIMEOUT", "UNAUTHENTICATED", "MISSING_CLI"]) {
      const error = `PULL_REQUEST_${reason}: later`;
      const passing = evaluateReadFailure(settled({ readFailures: 7 }), error);
      expect(passing.watch).toMatchObject({ readFailures: 7, lastError: error });
      expect(passing.end).toBeUndefined();
    }
    const limited = evaluateReadFailure(
      settled({ readFailures: 7 }),
      "PULL_REQUEST_RATE_LIMITED: later",
    );
    const good = run(limited.watch);
    expect(good.watch.readFailures).toBe(0);
    expect(good.watch.lastError).toBeUndefined();
  });
});

describe("holding, reopen and pending wakes", () => {
  it("holds while the baseline or checks are pending, or always until merged", () => {
    const base = createWatch({ startedAt: START, startedBy: "agent", until: "checks" });
    expect(watchHolds(base)).toBe(true);
    expect(watchHolds(settled({ checksPending: true }))).toBe(true);
    expect(watchHolds(settled({ checksPending: false }))).toBe(false);
    expect(watchHolds(settled({ checksPending: false, until: "merged" }))).toBe(true);
    expect(watchHolds(withPending(settled({ until: "merged" }), [{ kind: "merged" }]))).toBe(false);
  });

  it("reopens checks: pending again, a new pass may be told", () => {
    const watch = reopenWatch(
      settled({ checksPending: false, toldPassed: ["check:test"], approvalAnnounced: true }),
      START + 5 * MIN,
    );
    expect(watch).toMatchObject({
      checksPending: true,
      checksAwaitedSince: START + 5 * MIN,
      toldPassed: [],
      approvalAnnounced: false,
    });
    expect(run(watch, { checkRuns: [req("test", "success")] }).events).toEqual([
      { kind: "checks-passed", count: 1, required: true },
    ]);
  });

  it("merges pending events per kind and keeps a stable digest", () => {
    const failedA: WatchEvent = { kind: "checks-failed", failed: [{ name: "a" }] };
    const failedB: WatchEvent = { kind: "checks-failed", failed: [{ name: "b" }, { name: "a" }] };
    expect(
      mergeEvents([failedA, { kind: "conflicting" }], [failedB, { kind: "conflicting" }]),
    ).toEqual([
      { kind: "checks-failed", failed: [{ name: "a" }, { name: "b" }] },
      { kind: "conflicting" },
    ]);
    const one = withPending(settled(), [failedA]);
    expect(withPending(settled(), [failedA]).pending?.digest).toBe(one.pending?.digest);
    expect(withPending(settled({ toldFailed: ["x"] }), [failedA]).pending?.digest).not.toBe(
      one.pending?.digest,
    );
    expect(withPending(one, [])).toBe(one);
    expect(PullRequestWatchSchema.safeParse(one).success).toBe(true);
    // The same wake after a delivered one (fail, rerun, the same fail) gets its own digest.
    const again = withPending(deliveredWake(one), [failedA]);
    expect(again.pending?.digest).not.toBe(one.pending?.digest);
    expect(PullRequestWatchSchema.safeParse(again).success).toBe(true);
  });

  it("waits for checks on a fresh head without any, so checks done before the first read wake", () => {
    const none = snapshotOf(detail());
    const agent = createWatch({
      startedAt: START,
      startedBy: "agent",
      until: "checks",
      snapshot: none,
    });
    expect(agent).toMatchObject({ checksPending: true, checksAwaitedSince: START });
    const recent = createWatch({
      startedAt: START,
      startedBy: "user",
      until: "checks",
      snapshot: none,
    });
    expect(recent.checksPending).toBe(true);
    const old = createWatch({
      startedAt: START + 60 * MIN,
      startedBy: "user",
      until: "checks",
      snapshot: none,
    });
    expect(old.checksPending).toBe(false);
    // Checks that started and failed before the first read are told.
    expect(kinds(run(agent, { checkRuns: [req("test", "failure")] }).events)).toEqual([
      "checks-failed",
    ]);
    // A repository without CI stops holding the session after the no-checks window.
    const quiet = run(agent, {}, { now: START + 16 * MIN });
    expect(quiet.events).toEqual([{ kind: "no-checks", minutes: 15 }]);
    expect(quiet.watch.checksPending).toBe(false);
  });

  it("names the outcome of a wake", () => {
    expect(wakeOutcome([{ kind: "checks-passed", count: 1, required: true }])).toBe("completed");
    expect(wakeOutcome([{ kind: "merged" }])).toBe("completed");
    expect(wakeOutcome([{ kind: "needs-rebase" }, { kind: "merged" }])).toBe("failed");
    expect(wakeOutcome([{ kind: "remarks", items: [] }])).toBe("updated");
  });
});
