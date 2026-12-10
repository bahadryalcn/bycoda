import { describe, expect, it } from "vitest";
import { rankConnectionName, scoreSearchDocument, tokenizeSearchText } from "./tool-search";

describe("tool-search", () => {
  it("tokenizes camelCase, acronyms, snake_case and normalizes common English plurals", () => {
    expect(tokenizeSearchText("listGitHubPRs_and_repositories")).toEqual([
      "list",
      "git",
      "hub",
      "pr",
      "and",
      "repository",
    ]);
    expect(tokenizeSearchText("parseXMLClientURLs")).toEqual(["parse", "xml", "client", "url"]);
    expect(tokenizeSearchText("branches statuses headless")).toEqual([
      "branch",
      "status",
      "headless",
    ]);
    expect(tokenizeSearchText("databases releases responses leases sizes authorizes")).toEqual([
      "database",
      "release",
      "response",
      "lease",
      "size",
      "authorize",
    ]);
  });

  it("matches camelCase queries, mixed-case compounds in both directions, and bidirectional synonyms", () => {
    const githubTool = {
      exactKeys: ["create_pull_request"],
      identity: "github create_pull_request",
      parameters: ["repo", "dir", "env"],
      prose: "Open a PR on GitHub using OAuth or iOS devServers",
    };
    expect(scoreSearchDocument("createPullRequest", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("listPRs", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("github", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("GitHub", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("oauth", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("OAuth", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("ios", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("iOS", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("devservers", githubTool).score).toBeGreaterThan(0);
    // Reverse synonyms: full-word queries match abbreviated schema parameter names.
    expect(scoreSearchDocument("repository", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("directory", githubTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("environment", githubTool).score).toBeGreaterThan(0);
  });

  it("stays linear-time on long uppercase runs without catastrophic backtracking", () => {
    const start = performance.now();
    const tokens = tokenizeSearchText("A".repeat(50_000));
    expect(tokens).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it("ranks identity above parameters and prose, and supports prefixes and synonyms", () => {
    const prTool = {
      exactKeys: ["create_pull_request"],
      identity: "github create_pull_request",
      parameters: ["repository", "milestone", "assignees"],
      prose: "Open a pull request on GitHub",
    };
    const issueTool = {
      exactKeys: ["create_issue"],
      identity: "github create_issue",
      parameters: ["repository", "labels"],
      prose: "Open a tracker issue",
    };
    expect(scoreSearchDocument("milestone", prTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("milestone", issueTool).score).toBe(0);
    expect(scoreSearchDocument("repo", prTool).score).toBeGreaterThan(0);
    expect(scoreSearchDocument("pr", prTool).score).toBeGreaterThan(
      scoreSearchDocument("pr", issueTool).score,
    );
    expect(scoreSearchDocument("create_pull_request", prTool).exact).toBe(true);
    // Two-character non-synonym terms do not spuriously prefix-match unrelated words.
    expect(scoreSearchDocument("mi", prTool).score).toBe(0);
  });

  it("supports short substring fallback when provided and ranks connection names by exact and prefix", () => {
    expect(
      scoreSearchDocument("f", {
        exactKeys: ["fs"],
        identity: "fs",
        prose: "Filesystem",
        fallbackText: "fs Filesystem",
      }).score,
    ).toBeGreaterThan(0);
    expect(rankConnectionName("postgres", "post")).toBeGreaterThan(0);
    expect(rankConnectionName("postgres", "postgres")).toBeGreaterThan(
      rankConnectionName("postgres-readonly", "postgres"),
    );
  });

  it("ranks direct identity matches above alias hits, and alias hits above parameters and prose", () => {
    const direct = scoreSearchDocument("browser", {
      identity: "conversation:browser.preview browser",
      aliases: "open url webpage",
      prose: "Open and verify a browser preview",
    });
    const aliasOnly = scoreSearchDocument("browser", {
      identity: "conversation:logs.read logs",
      aliases: "console errors server logs browser logs",
      prose: "Read logs",
    });
    const paramOnly = scoreSearchDocument("browser", {
      identity: "conversation:other.read other",
      parameters: ["browser"],
      prose: "Other tool",
    });
    const proseOnly = scoreSearchDocument("browser", {
      identity: "conversation:other.read other",
      prose: "Mentions browser in prose",
    });
    expect(direct.score).toBeGreaterThan(aliasOnly.score);
    expect(aliasOnly.score).toBeGreaterThan(paramOnly.score);
    expect(paramOnly.score).toBeGreaterThan(proseOnly.score);
  });
});
