import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxItem, InboxProvider } from "./githubTasks";

const mocks = vi.hoisted(() => ({
  nativeRead: vi.fn(),
  githubStatus: vi.fn(),
  githubWorkItem: vi.fn(),
  githubWorkItemDetails: vi.fn(),
  listInboxItems: vi.fn(),
  peekInboxList: vi.fn(),
  githubRepo: vi.fn(),
  jiraConnected: vi.fn(),
  jiraIssueDetails: vi.fn(),
  peekJiraIssueDetails: vi.fn(),
  knownJiraFilterIssues: vi.fn(),
  linearConnected: vi.fn(),
  linearIssueDetails: vi.fn(),
  peekLinearIssueDetails: vi.fn(),
  gitlabConnected: vi.fn(),
  gitlabRepo: vi.fn(),
  gitlabWorkItemDetails: vi.fn(),
  peekGitlabWorkItemDetails: vi.fn(),
  azureDevOpsConnected: vi.fn(),
  azureDevOpsRepo: vi.fn(),
  azureDevOpsWorkItemDetails: vi.fn(),
  peekAzureDevOpsWorkItemDetails: vi.fn(),
}));
vi.mock("./githubTasks", () => mocks);
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.nativeRead }));
vi.mock("./githubRepositories", () => mocks);
const remote = vi.hoisted(() => ({
  remoteMachineFor: vi.fn(),
  loadRemoteCapabilities: vi.fn(),
  remoteRequest: vi.fn(),
  machineProjects: vi.fn(),
}));
vi.mock("../../connections/public/connections", () => remote);
vi.mock("../../automations/public/hostMachines", () => remote);
vi.mock("./jira", () => mocks);
vi.mock("./linear", () => mocks);
vi.mock("./gitlab", () => mocks);
vi.mock("./azureDevOps", () => mocks);

import {
  WORK_ITEM_ALIASES,
  providerForAlias,
  parseWorkItemQuery,
  workItemAliasHints,
  workItemMentionToken,
  findWorkItemMentions,
  rankWorkItemMentions,
  workItemMentionCandidates,
  searchWorkItemMentionCandidates,
  mergeWorkItemMentionCandidates,
} from "../public/workItemMentions";

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    provider: "github",
    kind: "issue",
    number: 142,
    repo: "owner/repo",
    title: "Fix auth crash",
    state: "open",
    url: "https://example.test/142",
    updatedAt: "",
    labels: [],
    assignees: [],
    draft: false,
    projectPath: "/repo",
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.nativeRead.mockResolvedValue([]);
  mocks.peekInboxList.mockReturnValue({ items: [], errors: {} });
  mocks.knownJiraFilterIssues.mockReturnValue([]);
  mocks.githubRepo.mockResolvedValue("owner/repo");
  mocks.gitlabRepo.mockResolvedValue("group/proj");
  mocks.azureDevOpsRepo.mockResolvedValue("project");
  for (const read of [
    mocks.githubWorkItemDetails,
    mocks.jiraIssueDetails,
    mocks.linearIssueDetails,
    mocks.gitlabWorkItemDetails,
    mocks.azureDevOpsWorkItemDetails,
  ])
    read.mockResolvedValue({ body: "Tracker body", author: "owner" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("work-item mention syntax", () => {
  it("recognizes every case-insensitive alias", () => {
    for (const [provider, aliases] of Object.entries(WORK_ITEM_ALIASES)) {
      for (const alias of aliases) {
        expect(providerForAlias(alias.toUpperCase())).toBe(provider);
        expect(parseWorkItemQuery(`${alias.toUpperCase()}:ENG-4`)).toEqual({
          provider,
          alias,
          rest: "ENG-4",
        });
        expect(findWorkItemMentions(`@${alias.toUpperCase()}:ENG-4`)[0]?.provider).toBe(provider);
      }
    }
    expect(providerForAlias("unknown")).toBeUndefined();
    expect(parseWorkItemQuery("jr:")).toEqual({ provider: "jira", alias: "jr", rest: "" });
    expect(parseWorkItemQuery("jira")).toBeNull();
    expect(parseWorkItemQuery("unknown:42")).toBeNull();
  });

  it("strips trailing punctuation and preserves offsets and raw spelling", () => {
    const text = "Read @JR:PROJ-123.,;:!?)]}\"' next @gl:group/proj!57!";
    const mentions = findWorkItemMentions(text);
    expect(mentions.map(({ ref }) => ref)).toEqual(["PROJ-123", "group/proj!57"]);
    expect(mentions[0]).toMatchObject({ alias: "jr", raw: "@JR:PROJ-123", start: 5, end: 17 });
    for (const mention of mentions)
      expect(text.slice(mention.start, mention.end)).toBe(mention.raw);
  });

  it("skips emails, unknown aliases, empty refs and non-whitespace boundaries", () => {
    expect(
      findWorkItemMentions("user@gh:42 (@gh:43) @other:44 @jr: @gh:45").map(({ ref }) => ref),
    ).toEqual(["45"]);
  });

  it("skips inline code with matching tick runs, fences and blockquote lines", () => {
    const text = [
      "`@gh:1` ``code ` @jr:P-2`` @gh:3",
      "> @gh:4",
      "   > > @gh:5",
      "~~~ts",
      "@gh:6",
      "~~~",
      "````",
      "@gh:7",
      "```",
      "@gh:8",
      "````",
      "@gh:9",
      "```",
      "@gh:10",
    ].join("\n");
    expect(findWorkItemMentions(text).map(({ ref }) => ref)).toEqual(["3", "9"]);
    expect(findWorkItemMentions("`unclosed @gh:11").map(({ ref }) => ref)).toEqual(["11"]);
    expect(findWorkItemMentions("`code\n@gh:12` @gh:13").map(({ ref }) => ref)).toEqual(["13"]);
  });

  it("dedupes aliases by provider/ref and caps unique mentions at five", () => {
    expect(
      findWorkItemMentions("@jira:PROJ-1 @jr:proj-1 @gh:1 @gl:1 @ado:1 @ln:ENG-1 @gh:2").map(
        ({ provider, ref }) => [provider, ref],
      ),
    ).toEqual([
      ["jira", "PROJ-1"],
      ["github", "1"],
      ["gitlab", "1"],
      ["azuredevops", "1"],
      ["linear", "ENG-1"],
    ]);
  });
});

describe("picker helpers", () => {
  it("formats every provider and code-host kind", () => {
    expect(workItemMentionToken(item())).toBe("gh:owner/repo#142");
    expect(workItemMentionToken(item({ kind: "pr" }))).toBe("gh:owner/repo#142");
    expect(workItemMentionToken(item({ provider: "jira", identifier: "PROJ-123" }))).toBe(
      "jira:PROJ-123",
    );
    expect(workItemMentionToken(item({ provider: "linear", identifier: "ENG-4" }))).toBe(
      "linear:ENG-4",
    );
    expect(
      workItemMentionToken(
        item({ provider: "gitlab", repo: "group/proj", number: 57, kind: "pr" }),
      ),
    ).toBe("gl:group/proj!57");
    expect(workItemMentionToken(item({ provider: "gitlab", repo: "group/proj", number: 5 }))).toBe(
      "gl:group/proj#5",
    );
    expect(
      workItemMentionToken(item({ provider: "azuredevops", repo: "project", number: 12 })),
    ).toBe("ado:project#12");
  });

  it("returns matching alias rows in connected order, once per provider", () => {
    const connected: InboxProvider[] = ["gitlab", "jira", "github", "jira"];
    expect(workItemAliasHints("", connected).map(({ provider }) => provider)).toEqual([
      "gitlab",
      "jira",
      "github",
    ]);
    expect(workItemAliasHints("J", connected)).toEqual([
      { provider: "jira", aliases: ["jira", "jr", "j"], matched: "jira" },
    ]);
    expect(workItemAliasHints("gi", connected).map(({ matched }) => matched)).toEqual([
      "gitlab",
      "github",
    ]);
    expect(workItemAliasHints("jira:", connected)).toEqual([]);
  });

  it("ranks exact refs above prefixes and title words; filters and caps results", () => {
    const title = item({ number: 1, title: "142 fixes" });
    const prefix = item({ number: 1420 });
    const exact = item();
    expect(rankWorkItemMentions([title, prefix, exact], "142")).toEqual([exact, prefix, title]);
    const jira = item({ provider: "jira", identifier: "ENG-42" });
    expect(rankWorkItemMentions([exact, jira], "jr:eng-42")).toEqual([jira]);
    expect(rankWorkItemMentions([exact, jira], "fix cr", "github")).toEqual([exact]);
    expect(rankWorkItemMentions([exact], "missing")).toEqual([]);
    expect(
      rankWorkItemMentions(
        Array.from({ length: 12 }, (_, number) => item({ number })),
        "",
      ),
    ).toHaveLength(10);
  });

  it("orders identifier prefixes by length and number before title words", () => {
    const rows = [900, 99, 9, 91, 90].map((number) =>
      item({ provider: "jira", number, identifier: `PROJ-${number}` }),
    );
    const title = item({ provider: "jira", number: 1, title: "proj-9 regression" });
    for (const query of ["jira:proj-9", "jr:9"])
      expect(rankWorkItemMentions([title, ...rows], query).map((row) => row.number)).toEqual(
        query === "jr:9" ? [9, 90, 91, 99, 900] : [9, 90, 91, 99, 900, 1],
      );
    const github = [1400, 149, 14, 140].map((number) => item({ number }));
    for (const query of ["gh:14", "gh:owner/repo#14"])
      expect(rankWorkItemMentions(github, query).map((row) => row.number)).toEqual([
        14, 140, 149, 1400,
      ]);
  });

  it("puts open items before completed items", () => {
    expect(
      rankWorkItemMentions([item({ state: "closed" }), item({ number: 1420 })], "142").map(
        (row) => row.number,
      ),
    ).toEqual([1420, 142]);
  });
});

describe("provider reads", () => {
  it("dedupes cached, search and exact sources without conflating providers or GitLab kinds", () => {
    const cached = item({ title: "Cached" });
    const fresh = item({ title: "Fresh" });
    const other = item({ provider: "gitlab" });
    expect(mergeWorkItemMentionCandidates([cached, other], [fresh])).toEqual([fresh, other]);
    expect(mergeWorkItemMentionCandidates([other], [item({ ...other, kind: "pr" })])).toHaveLength(
      2,
    );
  });

  it("keeps cached rows after provider search failure", async () => {
    mocks.peekInboxList.mockReturnValue({ items: [item()] });
    mocks.githubWorkItem.mockRejectedValue(new Error("offline"));
    const result = await workItemMentionCandidates("/repo", "github", "142", ["github"]);
    expect(result).toEqual([item()]);
  });
  it("reports a typed search failure next to the cached rows, with the machine name", async () => {
    mocks.peekInboxList.mockReturnValue({ items: [item()] });
    mocks.githubRepo.mockResolvedValue(null);
    const local = await searchWorkItemMentionCandidates("/repo", "github", "142", ["github"]);
    expect(local.items).toEqual([item()]);
    expect(local.failure).toMatchObject({ failure: "repository-unresolved", provider: "github" });
    expect(local.machine).toBeUndefined();
    remote.remoteMachineFor.mockResolvedValue({ id: "m", environmentId: "env", name: "Box" });
    remote.loadRemoteCapabilities.mockResolvedValue([]);
    const away = await searchWorkItemMentionCandidates("remote://env/home/me/app", "github", "1", [
      "github",
    ]);
    expect(away).toMatchObject({ failure: { failure: "remote-host-unavailable" }, machine: "Box" });
  });
  it("uses cached candidates, filters provider, fetches on cache miss, and fails open", async () => {
    const rows = [item(), item({ provider: "jira" })];
    mocks.peekInboxList.mockReturnValue({ items: rows });
    expect(await workItemMentionCandidates("/repo", "jira")).toEqual([rows[1]]);
    expect(mocks.listInboxItems).not.toHaveBeenCalled();
    mocks.peekInboxList.mockReturnValue(null);
    mocks.listInboxItems.mockResolvedValue({ items: rows });
    expect(await workItemMentionCandidates("/repo")).toEqual(rows);
    expect(mocks.listInboxItems).toHaveBeenCalledWith([{ path: "/repo" }], {
      assignedToMe: false,
      state: "open",
      search: "",
    });
    mocks.listInboxItems.mockRejectedValue(new Error("offline"));
    expect(await workItemMentionCandidates("/repo")).toEqual([]);
  });

  it("caches connected providers for 60 seconds and dedupes concurrent requests", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    mocks.githubStatus.mockResolvedValue({ connected: true });
    mocks.jiraConnected.mockRejectedValue(new Error("offline"));
    mocks.linearConnected.mockResolvedValue({ connected: true });
    mocks.gitlabConnected.mockResolvedValue({ connected: false });
    mocks.azureDevOpsConnected.mockResolvedValue({ connected: true });
    const { connectedWorkItemProviders } = await import("./workItemMentions");
    expect(await Promise.all([connectedWorkItemProviders(), connectedWorkItemProviders()])).toEqual(
      [
        ["github", "linear", "azuredevops"],
        ["github", "linear", "azuredevops"],
      ],
    );
    const providers = await connectedWorkItemProviders();
    providers.length = 0;
    expect(await connectedWorkItemProviders()).toHaveLength(3);
    expect(mocks.githubStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_001);
    await connectedWorkItemProviders();
    expect(mocks.githubStatus).toHaveBeenCalledTimes(2);
  });

  it("propagates typed remote search errors from the candidate model", async () => {
    remote.remoteMachineFor.mockResolvedValue({ id: "machine", environmentId: "env" });
    remote.loadRemoteCapabilities.mockResolvedValue([]);
    await expect(
      workItemMentionCandidates("remote://env/home/me/app", "github", "123"),
    ).rejects.toMatchObject({ failure: "remote-host-unavailable", provider: "github" });
  });
});
