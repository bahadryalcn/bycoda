import { describe, expect, it } from "vitest";
import { githubRepoOfPrUrl } from "./GitPullRequestSection";

describe("githubRepoOfPrUrl", () => {
  it("reads owner/name from a github.com pull request link", () => {
    expect(githubRepoOfPrUrl("https://github.com/bycoda/bycoda/pull/1886")).toBe("bycoda/bycoda");
    expect(githubRepoOfPrUrl("https://github.com/bycoda/bycoda/pull/1886/checks")).toBe(
      "bycoda/bycoda",
    );
  });

  it("refuses other hosts, other pages and malformed links", () => {
    expect(githubRepoOfPrUrl("https://gitlab.com/bycoda/bycoda/pull/1")).toBeNull();
    expect(githubRepoOfPrUrl("https://github.com/bycoda/bycoda/issues/1")).toBeNull();
    expect(githubRepoOfPrUrl("https://github.com/bycoda")).toBeNull();
    expect(githubRepoOfPrUrl("not a url")).toBeNull();
  });
});
