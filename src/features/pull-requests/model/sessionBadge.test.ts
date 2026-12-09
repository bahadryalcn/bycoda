import { describe, expect, it } from "vitest";
import type { SessionPullRequestSummary } from "../../../shared/model/host-contracts/pull-requests";
import { isSamePullRequest, sessionBadgeItem } from "./sessionBadge";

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

describe("sessionBadgeItem", () => {
  it("shows the newest pull request the Host links when the user linked nothing", () => {
    expect(sessionBadgeItem({ pullRequests: [summary(9), summary(4)] })).toEqual({
      item: pr(9),
      pullRequest: summary(9),
    });
  });

  it("keeps the user's linked pull request and adds its own summary", () => {
    expect(
      sessionBadgeItem({
        linkedWorkItem: { ...pr(4), repo: "Acme/App" },
        pullRequests: [summary(9), summary(4)],
      }),
    ).toEqual({ item: { ...pr(4), repo: "Acme/App" }, pullRequest: summary(4) });
    expect(sessionBadgeItem({ linkedWorkItem: pr(5), pullRequests: [summary(9)] })).toEqual({
      item: pr(5),
    });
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
