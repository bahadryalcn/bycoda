import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { SessionPullRequestLink } from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestLinksQuery } from "../model/pullRequestQueries";
import { cachedPullRequestLinks } from "./useSessionPullRequests";

const link = (id: string, sessionId: string, number: number): SessionPullRequestLink => ({
  id,
  sessionId,
  projectId: "p1",
  ref: { host: "github.com", repo: "acme/app", number },
  url: `https://github.com/acme/app/pull/${number}`,
  source: "agent",
  linkedAt: number,
});

describe("cachedPullRequestLinks", () => {
  it("joins the project-wide and per-session reads of one checkout without duplicates", () => {
    const client = new QueryClient();
    client.setQueryData(pullRequestLinksQuery("/repo").queryKey, [
      link("a", "s1", 1),
      link("b", "s2", 2),
    ]);
    client.setQueryData(pullRequestLinksQuery("/repo", "s2").queryKey, [link("b", "s2", 2)]);
    client.setQueryData(pullRequestLinksQuery("/other").queryKey, [link("c", "s3", 3)]);
    expect(cachedPullRequestLinks(client, "/repo").map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(cachedPullRequestLinks(client, "/missing")).toEqual([]);
  });

  it("does not retry definitive session-not-found refusals on pullRequests.links", () => {
    const query = pullRequestLinksQuery("/repo", "draft-1");
    const retry = query.retry as (failureCount: number, error: unknown) => boolean;
    expect(typeof retry).toBe("function");
    expect(retry(0, new Error("Host rejected request: Session not found on this machine"))).toBe(
      false,
    );
    expect(retry(0, "Host rejected request: Session belongs to another project.")).toBe(false);
    expect(retry(0, new Error("Machine is unreachable"))).toBe(true);
    expect(retry(3, new Error("Machine is unreachable"))).toBe(false);
  });
});
