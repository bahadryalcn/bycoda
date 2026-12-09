import { describe, expect, it } from "vitest";
import {
  isPullRequestRef,
  parsePullRequestKey,
  parsePullRequestUrl,
  pullRequestKey,
  pullRequestUrl,
  samePullRequest,
} from "./pull-request-ref";

const ref = { host: "github.com" as const, repo: "acme/app", number: 12 };

describe("pull request refs", () => {
  it("parses a github.com pull request link into its ref and canonical form", () => {
    expect(parsePullRequestUrl(" https://github.com/acme/app/pull/12/files?x=1 ")).toEqual({
      ref,
      url: "https://github.com/acme/app/pull/12",
      number: 12,
    });
  });

  it("rejects other hosts, other paths, zero numbers and dot segments", () => {
    for (const raw of [
      "http://github.com/acme/app/pull/12",
      "https://example.com/acme/app/pull/12",
      "https://github.com/acme/app/issues/12",
      "https://github.com/acme/app/pull/0",
      "https://github.com/acme/../pull/3",
      "https://github.com/acme/app%2f/pull/3",
    ])
      expect(parsePullRequestUrl(raw)).toBeUndefined();
  });

  it("round-trips the key and builds the url", () => {
    expect(pullRequestKey(ref)).toBe("github.com/acme/app#12");
    expect(parsePullRequestKey("github.com/acme/app#12")).toEqual(ref);
    expect(parsePullRequestKey("github.com/acme#12")).toBeUndefined();
    expect(parsePullRequestKey("gitlab.com/acme/app#12")).toBeUndefined();
    expect(pullRequestUrl(ref)).toBe("https://github.com/acme/app/pull/12");
  });

  it("validates refs from clients before they reach a request path", () => {
    expect(isPullRequestRef(ref)).toBe(true);
    expect(isPullRequestRef({ ...ref, repo: "acme/app/extra" })).toBe(false);
    expect(isPullRequestRef({ ...ref, repo: "acme/.." })).toBe(false);
    expect(isPullRequestRef({ ...ref, repo: "acme/a b" })).toBe(false);
    expect(isPullRequestRef({ ...ref, number: 1.5 })).toBe(false);
  });

  it("compares repositories without case, as GitHub does", () => {
    expect(samePullRequest(ref, { ...ref, repo: "Acme/App" })).toBe(true);
    expect(samePullRequest(ref, { ...ref, number: 13 })).toBe(false);
  });
});
