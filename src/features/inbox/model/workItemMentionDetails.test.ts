import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxItem } from "./githubTasks";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  jiraIssueDetails: vi.fn(),
  linearIssueDetails: vi.fn(),
  gitlabRepo: vi.fn(),
  gitlabWorkItemDetails: vi.fn(),
  azureDevOpsRepo: vi.fn(),
  azureDevOpsWorkItemDetails: vi.fn(),
}));
vi.mock("./workItemMentionSearch", async () => ({
  ...(await vi.importActual<object>("./workItemMentionSearch")),
  searchWorkItemMentions: mocks.search,
}));
vi.mock("./jira", async () => ({ ...(await vi.importActual<object>("./jira")), ...mocks }));
vi.mock("./linear", async () => ({ ...(await vi.importActual<object>("./linear")), ...mocks }));
vi.mock("./gitlab", async () => ({ ...(await vi.importActual<object>("./gitlab")), ...mocks }));
vi.mock("./azureDevOps", async () => ({
  ...(await vi.importActual<object>("./azureDevOps")),
  ...mocks,
}));

import { readMentionedWorkItems } from "./workItemMentionDetails";

const item = (overrides: Partial<InboxItem>): InboxItem => ({
  provider: "jira",
  kind: "jira",
  number: 12,
  repo: "",
  title: "Checkout fails",
  state: "Open",
  url: "https://tracker.test/12",
  updatedAt: "",
  labels: [],
  assignees: [],
  draft: false,
  projectPath: "",
  ...overrides,
});
const signal = () => new AbortController().signal;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.search.mockResolvedValue([]);
  mocks.gitlabRepo.mockResolvedValue("acme/shop");
  mocks.azureDevOpsRepo.mockResolvedValue("shop");
  for (const read of [
    mocks.jiraIssueDetails,
    mocks.linearIssueDetails,
    mocks.gitlabWorkItemDetails,
    mocks.azureDevOpsWorkItemDetails,
  ])
    read.mockResolvedValue({ body: "Description", author: "someone" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("reads Jira and Linear items without a project and keeps only the listed fields", async () => {
  mocks.search.mockImplementation(async (_cwd: string, [provider]: string[]) => [
    item({
      provider: provider as "jira",
      identifier: "SHOP-12",
      ...(provider === "linear" ? { id: "linear-id" } : {}),
    }),
  ]);
  const expected = {
    kind: "issue",
    body: "Description",
    title: "Checkout fails",
    state: "Open",
    url: "https://tracker.test/12",
  };
  expect(
    await readMentionedWorkItems(
      [
        { provider: "jira", ref: "shop-12" },
        { provider: "linear", ref: "SHOP-12" },
      ],
      null,
      signal(),
    ),
  ).toEqual([expected, expected]);
  expect(mocks.jiraIssueDetails).toHaveBeenCalledExactlyOnceWith("SHOP-12");
  expect(mocks.linearIssueDetails).toHaveBeenCalledExactlyOnceWith("linear-id");
});

it("never reads an issue that the search, which leaves out hidden projects, did not find", async () => {
  mocks.search.mockResolvedValue([item({ identifier: "SHOP-120" })]);
  expect(
    await readMentionedWorkItems([{ provider: "jira", ref: "SHOP-12" }], "/shop", signal()),
  ).toEqual([null]);
  expect(mocks.jiraIssueDetails).not.toHaveBeenCalled();
});

it("reads only the project's own repository", async () => {
  expect(
    await readMentionedWorkItems(
      [
        { provider: "gitlab", ref: "acme/private#5" },
        { provider: "azuredevops", ref: "other#5" },
        { provider: "gitlab", ref: "acme/shop!5" },
      ],
      "/shop",
      signal(),
    ),
  ).toEqual([null, null, { kind: "pr", body: "Description" }]);
  expect(mocks.gitlabWorkItemDetails).toHaveBeenCalledExactlyOnceWith("acme/shop", "pr", 5);
  expect(mocks.azureDevOpsWorkItemDetails).not.toHaveBeenCalled();
});

it("reads no code host without a project", async () => {
  expect(
    await readMentionedWorkItems([{ provider: "gitlab", ref: "acme/shop#5" }], null, signal()),
  ).toEqual([null]);
  expect(mocks.gitlabRepo).not.toHaveBeenCalled();
  expect(mocks.gitlabWorkItemDetails).not.toHaveBeenCalled();
});

it("tries an Azure DevOps pull request when there is no such work item", async () => {
  mocks.azureDevOpsWorkItemDetails.mockImplementation(async (_repo: string, kind: string) => {
    if (kind === "issue") throw new Error("Not found");
    return { body: "Pull request" };
  });
  expect(
    await readMentionedWorkItems([{ provider: "azuredevops", ref: "#12" }], "/shop", signal()),
  ).toEqual([{ kind: "pr", body: "Pull request" }]);
});

it("refuses invalid names before any read", async () => {
  expect(
    await readMentionedWorkItems(
      [
        { provider: "jira", ref: "../secrets" },
        { provider: "gitlab", ref: "acme/shop#0" },
      ],
      "/shop",
      signal(),
    ),
  ).toEqual([null, null]);
  expect(mocks.search).not.toHaveBeenCalled();
  expect(mocks.gitlabRepo).not.toHaveBeenCalled();
});

it("keeps finished items when the time is up", async () => {
  const controller = new AbortController();
  mocks.gitlabWorkItemDetails.mockImplementation((_repo: string, _kind: string, number: number) =>
    number === 1 ? Promise.resolve({ body: "Fast" }) : new Promise(() => {}),
  );
  const read = readMentionedWorkItems(
    [
      { provider: "gitlab", ref: "#1" },
      { provider: "gitlab", ref: "#2" },
    ],
    "/shop",
    controller.signal,
  );
  await vi.waitFor(() => expect(mocks.gitlabWorkItemDetails).toHaveBeenCalledTimes(2));
  await Promise.resolve();
  controller.abort();
  expect(await read).toEqual([{ kind: "issue", body: "Fast" }, null]);
});
