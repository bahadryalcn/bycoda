// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  clearJiraCache,
  disconnectJira,
  jiraIssueDetails,
  jiraIssueThread,
  jiraIssueComment,
  jiraProjectIdsForFetch,
  knownJiraFilterIssues,
  listJiraIssues,
  peekJiraIssueDetails,
  peekJiraIssueThread,
  readHiddenJiraProjectIds,
  requireHiddenJiraProjectIds,
  saveHiddenJiraProjectIds,
  saveJiraConfig,
  subscribeJiraScope,
  type JiraIssue,
} from "./jira";
import { clearInboxCache, listInboxItems, inboxItemStatus, inboxStartDraft } from "./githubTasks";
import { inboxTrackerDescription } from "./inboxContext";
import { fetchJiraInboxPage } from "./jiraInboxPage";
import { clearPendingInboxSelfActivity, consumeInboxSelfActivity } from "./inboxSelfActivity";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const issue: JiraIssue = {
  provider: "jira",
  kind: "jira",
  id: "10042",
  identifier: "ENG-42",
  number: 42,
  title: "Fix auth",
  url: "https://acme.atlassian.net/browse/ENG-42",
  state: "In Progress",
  stateType: "indeterminate",
  updatedAt: "2026-09-23T10:00:00Z",
  labels: [],
  assignees: [],
  draft: false,
  repo: "ENG",
  teamId: "10000",
  teamName: "Engineering",
  projectPath: "",
};
const projects = [
  { id: "10000", key: "ENG", name: "Engineering" },
  { id: "10001", key: "OPS", name: "Operations" },
];
const query = { assignedToMe: true, state: "open", search: "" } as const;

beforeEach(() => {
  clearInboxCache();
  clearPendingInboxSelfActivity();
  localStorage.clear();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "jira_status") return { connected: true };
    if (command.endsWith("_status")) return { connected: false };
    if (command === "jira_list_projects") return projects;
    if (command === "jira_list_issues") return [issue];
    if (command === "jira_list_issue_page") return { issues: [issue], nextPageToken: null };
    if (command === "jira_issue_details") return { body: "Reproduction steps", author: "Ada" };
    if (command === "jira_issue_thread") return { comments: [], truncated: false };
    if (command === "jira_issue_comment") return `${issue.url}?focusedCommentId=7`;
    if (command === "jira_set_config") return { connected: false, site: "", email: "" };
    throw new Error(`Unexpected command: ${command}`);
  });
});

describe("Jira inbox", () => {
  it("shares a cursor read without combining different pages", async () => {
    await Promise.all(
      ["first", "first", "second"].map((cursor) => fetchJiraInboxPage(query, cursor)),
    );
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it("shares equal Jira reads and reuses only a fresh matching revision", async () => {
    const options = { updatedAt: issue.updatedAt, maxAgeMs: 60_000 };
    const read = () =>
      Promise.all([
        jiraIssueDetails(issue.identifier, options),
        jiraIssueThread(issue.identifier, options),
      ]);
    await Promise.all([read(), read()]);
    await read();
    expect(invoke).toHaveBeenCalledTimes(2);
    options.updatedAt = "2026-09-24T00:00:00Z";
    await read();
    expect(invoke).toHaveBeenCalledTimes(4);
    options.maxAgeMs = 0;
    await read();
    expect(invoke).toHaveBeenCalledTimes(6);
  });

  it("coalesces matching list filters only until the account changes", async () => {
    const list = (id: string) => listJiraIssues({ ...query, projectIds: [id] });
    const reads = [list("1"), list("1"), list("2")];
    await Promise.resolve();
    clearJiraCache();
    await Promise.all([...reads, list("1")]);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("retains loaded filter choices across narrower reads and clears them with account caches", async () => {
    await listJiraIssues({ assignedToMe: false, state: "all", projectIds: [] });
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await listJiraIssues({
      assignedToMe: false,
      state: "all",
      projectIds: [],
      statuses: ["Test approved"],
    });
    expect(knownJiraFilterIssues()).toEqual([issue]);
    clearJiraCache();
    expect(knownJiraFilterIssues()).toEqual([]);
  });

  it("preserves assignee, reporter and comment avatar URLs through the UI data path", async () => {
    const avatarUrl = "https://acme.atlassian.net/secure/useravatar?avatarId=42";
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "jira_status") return { connected: true };
      if (command.endsWith("_status")) return { connected: false };
      if (command === "jira_list_projects") return projects;
      if (command === "jira_list_issue_page")
        return {
          issues: [{ ...issue, assignees: [{ login: "Ada", avatarUrl }] }],
          nextPageToken: null,
        };
      if (command === "jira_issue_details")
        return { body: "", author: "Ada", authorAvatarUrl: avatarUrl };
      if (command === "jira_issue_thread")
        return {
          comments: [{ id: "1", author: "Ada", authorAvatarUrl: avatarUrl }],
          truncated: false,
        };
      throw new Error(`Unexpected command: ${command}`);
    });
    expect((await listInboxItems([], query)).items[0].assignees[0].avatarUrl).toBe(avatarUrl);
    expect((await jiraIssueDetails("ENG-42")).authorAvatarUrl).toBe(avatarUrl);
    expect((await jiraIssueThread("ENG-42")).comments[0].authorAvatarUrl).toBe(avatarUrl);
  });

  it("forwards workflow/assignee values before limiting and isolates filtered caches", async () => {
    await listInboxItems([], {
      ...query,
      assignedToMe: false,
      jiraAssignees: ["account-1"],
      jiraUnassigned: true,
      jiraStatuses: ["Development in progress", "Test approved"],
    });
    expect(invoke).toHaveBeenCalledWith(
      "jira_list_issue_page",
      expect.objectContaining({
        assignedToMe: false,
        filters: {
          assigneeIds: ["account-1"],
          unassigned: true,
          statuses: ["Development in progress", "Test approved"],
        },
      }),
    );
    vi.mocked(invoke).mockClear();
    await listInboxItems([], { ...query, assignedToMe: false, jiraAssignees: ["account-2"] });
    expect(invoke).toHaveBeenCalledWith(
      "jira_list_issue_page",
      expect.objectContaining({
        filters: { assigneeIds: ["account-2"], unassigned: false, statuses: [] },
      }),
    );
  });

  it("does not contact Jira during opted-out background reads and keeps manual caches separate", async () => {
    const background = await listInboxItems([], { ...query, jiraEnabled: false }, { force: true });
    expect(background).toEqual({ items: [], errors: {} });
    expect(invoke).not.toHaveBeenCalledWith("jira_status");
    expect(invoke).not.toHaveBeenCalledWith("jira_list_issue_page", expect.anything());
    const manual = await listInboxItems([], query);
    expect(manual.items).toEqual([issue]);
  });
  it("loads account-wide issues without a local repository", async () => {
    const result = await listInboxItems([], query);
    expect(result).toEqual({
      items: [issue],
      errors: {},
      jiraPage: { token: null, total: undefined },
    });
    expect(invoke).toHaveBeenCalledWith("jira_list_issue_page", {
      assignedToMe: true,
      state: "open",
      projectIds: [],
      limit: 40,
      filters: { assigneeIds: [], unassigned: false, statuses: [] },
      nextPageToken: null,
    });
    expect(inboxItemStatus(issue)).toBe("Open");
    expect(inboxItemStatus({ ...issue, stateType: "done" })).toBe("Closed");
  });

  it("filters projects before fetching and skips when every project is hidden", async () => {
    await listInboxItems([], { ...query, jiraHiddenProjectIds: ["10001"] });
    expect(invoke).toHaveBeenCalledWith(
      "jira_list_issue_page",
      expect.objectContaining({ projectIds: ["10000"] }),
    );
    vi.mocked(invoke).mockClear();
    expect(
      (
        await listInboxItems([], {
          ...query,
          jiraHiddenProjectIds: ["10000", "10001"],
        })
      ).items,
    ).toEqual([]);
    expect(invoke).not.toHaveBeenCalledWith("jira_list_issue_page", expect.anything());
    expect(jiraProjectIdsForFetch(projects, ["deleted"])).toBeNull();
  });

  it("keeps GitHub items when Jira settings cannot be read", async () => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "jira_status") throw new Error("Jira settings are invalid");
      if (command === "git_github_repositories") return ["acme/web"];
      if (command === "git_github_work_items") {
        return (args as { kind: string }).kind === "issue"
          ? [{ ...issue, kind: "issue", repo: "acme/web" }]
          : [];
      }
      return original(command, args);
    });
    const result = await listInboxItems([{ path: "/repo" }], query);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].provider).toBe("github");
    expect(result.errors).toEqual({ jira: "Jira settings are invalid" });
  });

  it("provides Jira description and identifier to sessions", async () => {
    const description = await inboxTrackerDescription(issue);
    expect(invoke).toHaveBeenCalledWith("jira_issue_details", {
      key: "ENG-42",
    });
    expect(inboxStartDraft(issue, description)).toContain("ENG-42 Fix auth");
    expect(inboxStartDraft(issue, description)).toContain("Reproduction steps");
    vi.mocked(invoke).mockClear();
    expect(await inboxTrackerDescription(issue, "Provided description")).toBe(
      "Provided description",
    );
    expect(invoke).not.toHaveBeenCalled();
    await expect(inboxTrackerDescription({ ...issue, identifier: "" })).rejects.toThrow(
      "Missing Jira issue key",
    );
  });

  it("invalidates comments and suppresses notifications for the author's own comment", async () => {
    await jiraIssueThread(issue.identifier);
    expect(peekJiraIssueThread(issue.identifier)).not.toBeNull();
    await jiraIssueComment({ id: issue.id, key: issue.identifier }, "  Fixed\n\nPlease check  ");
    expect(invoke).toHaveBeenCalledWith("jira_issue_comment", {
      key: "ENG-42",
      body: "Fixed\n\nPlease check",
    });
    expect(peekJiraIssueThread(issue.identifier)).toBeNull();
    expect(consumeInboxSelfActivity(issue)).toBe(true);
    expect(consumeInboxSelfActivity(issue)).toBe(false);
  });

  it("clears credentials and cached descriptions on disconnect and reconnect", async () => {
    await jiraIssueDetails(issue.identifier);
    await disconnectJira();
    expect(invoke).toHaveBeenCalledWith("jira_set_config", {
      site: "",
      email: "",
      token: "",
    });
    expect(peekJiraIssueDetails(issue.identifier)).toBeNull();
    await jiraIssueDetails(issue.identifier);
    await saveJiraConfig({
      site: " acme ",
      email: " ada@example.com ",
      token: " token ",
    });
    expect(invoke).toHaveBeenCalledWith("jira_set_config", {
      site: "acme",
      email: "ada@example.com",
      token: "token",
    });
    expect(peekJiraIssueDetails(issue.identifier)).toBeNull();
  });

  it("does not restore a previous account's cache when a request finishes late", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = jiraIssueDetails(issue.identifier);
    clearJiraCache();
    resolve({ body: "Old account", author: "Ada" });
    await pending;
    expect(peekJiraIssueDetails(issue.identifier)).toBeNull();
  });
});

describe("jira issue details cache", () => {
  it("caps at 128 entries, evicting the least recently read", async () => {
    clearJiraCache();
    vi.mocked(invoke).mockImplementation(
      async (_command, args) => ({ key: (args as { key: string }).key }) as never,
    );
    for (let i = 0; i < 128; i++) await jiraIssueDetails(`LRU-${i}`);
    expect(peekJiraIssueDetails("LRU-0")).not.toBeNull();
    await jiraIssueDetails("LRU-128");

    expect(peekJiraIssueDetails("LRU-0")).not.toBeNull();
    expect(peekJiraIssueDetails("LRU-1")).toBeNull();
    expect(peekJiraIssueDetails("LRU-128")).not.toBeNull();
  });

  it("caps thread entries at 128, evicting the least recently read", async () => {
    clearJiraCache();
    vi.mocked(invoke).mockImplementation(
      async (_command, args) => ({ comments: [], key: (args as { key: string }).key }) as never,
    );
    for (let i = 0; i < 128; i++) await jiraIssueThread(`THR-${i}`);
    expect(peekJiraIssueThread("THR-0")).not.toBeNull();
    await jiraIssueThread("THR-128");

    expect(peekJiraIssueThread("THR-0")).not.toBeNull();
    expect(peekJiraIssueThread("THR-1")).toBeNull();
    expect(peekJiraIssueThread("THR-128")).not.toBeNull();
  });
});

describe("jira saved project scope", () => {
  it("separates an empty scope from an unreadable one and fails closed", () => {
    localStorage.removeItem("bycoda.jiraHiddenProjects");
    expect(readHiddenJiraProjectIds()).toEqual([]);
    localStorage.setItem("bycoda.jiraHiddenProjects", "{not json");
    expect(readHiddenJiraProjectIds()).toBeNull();
    expect(() => requireHiddenJiraProjectIds()).toThrow("scope is unavailable");
    localStorage.setItem("bycoda.jiraHiddenProjects", '{"a":1}');
    expect(readHiddenJiraProjectIds()).toBeNull();
    localStorage.removeItem("bycoda.jiraHiddenProjects");
  });

  it("pauses Jira results instead of widening them when the saved scope is unreadable", async () => {
    localStorage.setItem("bycoda.jiraHiddenProjects", "{not json");
    vi.mocked(invoke).mockClear();
    const result = await listInboxItems([], query);
    expect(result.items).toEqual([]);
    expect(result.errors.jira).toContain("scope is unavailable");
    expect(invoke).not.toHaveBeenCalledWith("jira_list_issue_page", expect.anything());
    localStorage.removeItem("bycoda.jiraHiddenProjects");
  });

  it("reports whether a save was read back and tells sibling windows", () => {
    const changed = vi.fn();
    const stop = subscribeJiraScope(changed);
    expect(saveHiddenJiraProjectIds(["10001"])).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent("storage", { key: "bycoda.jiraHiddenProjects" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
    expect(changed).toHaveBeenCalledTimes(2);
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(saveHiddenJiraProjectIds(["10002"])).toBe(false);
    setItem.mockRestore();
    expect(readHiddenJiraProjectIds()).toEqual(["10001"]);
    stop();
    localStorage.removeItem("bycoda.jiraHiddenProjects");
  });
});
