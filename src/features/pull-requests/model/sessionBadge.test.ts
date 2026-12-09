import { describe, expect, it } from "vitest";
import type {
  PullRequestSnapshot,
  PullRequestWatch,
  SessionPullRequestLink,
} from "../../../shared/model/host-contracts/pull-requests";
import {
  isSamePullRequest,
  linkSummary,
  sessionBadgeItem,
  sessionSummaries,
  type SessionPullRequestSummary,
} from "./sessionBadge";

function summary(number: number, repo = "acme/app"): SessionPullRequestSummary {
  return {
    linkId: `link-${number}`,
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    state: "open",
    source: "agent",
    watching: false,
    holding: false,
  };
}

const pr = (number: number) => ({
  kind: "pr" as const,
  repo: "acme/app",
  number,
  url: `https://github.com/acme/app/pull/${number}`,
});

const checks = {
  state: "failing" as const,
  total: 2,
  running: 0,
  passed: 1,
  failed: 1,
  awaitingApproval: 0,
  requiredTotal: 0,
  failing: ["web"],
};

function link(
  number: number,
  change: Partial<SessionPullRequestLink> = {},
): SessionPullRequestLink {
  return {
    id: `link-${number}`,
    sessionId: "s1",
    projectId: "p1",
    ref: { host: "github.com", repo: "acme/app", number },
    url: `https://github.com/acme/app/pull/${number}`,
    source: "agent",
    linkedAt: number,
    ...change,
  };
}

const watch = (change: Partial<PullRequestWatch> = {}): PullRequestWatch => ({
  startedAt: 1,
  startedBy: "agent",
  until: "merged",
  baseline: "done",
  headSha: null,
  checksPending: false,
  toldFailed: [],
  toldPassed: [],
  owedChecks: [],
  approvalAnnounced: false,
  approvalHolds: [],
  remarksThrough: "",
  remarkIds: [],
  conflictTold: false,
  behindTold: false,
  mergeQueueRemovalId: null,
  commentWakes: 0,
  readFailures: 0,
  ...change,
});

describe("linkSummary", () => {
  it("reads state and checks from the embedded snapshot and the watch from the link", () => {
    const snapshot = { state: "open", isDraft: true, checks } as PullRequestSnapshot;
    expect(linkSummary(link(4, { snapshot, watch: watch() }))).toEqual({
      linkId: "link-4",
      repo: "acme/app",
      number: 4,
      url: "https://github.com/acme/app/pull/4",
      state: "open",
      isDraft: true,
      checks,
      source: "agent",
      watching: true,
      holding: true,
    });
  });

  it("leaves state out until the Host has read the pull request", () => {
    const plain = linkSummary(link(4, { watch: watch({ until: "checks" }) }));
    expect(plain).not.toHaveProperty("state");
    expect(plain).toMatchObject({ watching: true, holding: false });
  });
});

describe("sessionSummaries", () => {
  it("groups links by session, newest first, at most ten per session", () => {
    const links = [
      ...Array.from({ length: 12 }, (_, index) => link(index + 1)),
      link(50, { sessionId: "s2" }),
    ];
    const bySession = sessionSummaries(links);
    expect(bySession.get("s1")?.map((entry) => entry.number)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
    ]);
    expect(bySession.get("s2")?.map((entry) => entry.number)).toEqual([50]);
    expect(bySession.get("s3")).toBeUndefined();
  });
});

describe("sessionBadgeItem", () => {
  it("shows the newest linked pull request when the row names nothing", () => {
    expect(sessionBadgeItem({ pullRequests: [summary(9), summary(4)] })).toEqual({
      item: pr(9),
      pullRequest: summary(9),
    });
  });

  it("keeps the row's linked pull request and adds its own summary", () => {
    expect(
      sessionBadgeItem({
        linkedWorkItem: { ...pr(4), repo: "Acme/App" },
        pullRequests: [summary(9), summary(4)],
      }),
    ).toEqual({ item: { ...pr(4), repo: "Acme/App" }, pullRequest: summary(4) });
    expect(sessionBadgeItem({ linkedWorkItem: pr(5), pullRequests: [summary(9)] })).toEqual({
      item: pr(5),
    });
    // Before the links read arrives (or without the service) the row shows the number alone.
    expect(sessionBadgeItem({ linkedWorkItem: pr(5) })).toEqual({ item: pr(5) });
  });

  it("keeps a linked issue and shows nothing without links", () => {
    const issue = { kind: "issue" as const, repo: "acme/app", number: 3, url: "u" };
    expect(sessionBadgeItem({ linkedWorkItem: issue, pullRequests: [summary(9)] })).toEqual({
      item: issue,
    });
    expect(sessionBadgeItem({})).toBeNull();
    expect(sessionBadgeItem({ pullRequests: [] })).toBeNull();
  });
});

describe("isSamePullRequest", () => {
  it("matches repository names without case and needs the same number", () => {
    expect(isSamePullRequest(summary(4), { repo: "ACME/app", number: 4 })).toBe(true);
    expect(isSamePullRequest(summary(4), { repo: "acme/app", number: 5 })).toBe(false);
    expect(isSamePullRequest(summary(4), { repo: "acme/web", number: 4 })).toBe(false);
  });
});
