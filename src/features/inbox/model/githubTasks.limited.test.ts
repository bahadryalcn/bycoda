// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InboxCollectionStatus } from "../ui/InboxCollectionStatus";
import {
  clearInboxCache,
  inboxReadReachedLimit,
  listInboxItems,
  peekInboxList,
  type InboxProvider,
} from "./githubTasks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../settings/public/experimentalFeatures", () => ({
  isInboxProviderEnabled: () => true,
}));

const query = { assignedToMe: false, state: "open", search: "", githubKinds: ["issue"] } as const;
const projects = [{ path: "/tmp/repo" }];

function githubRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    kind: "issue",
    number: index + 1,
    title: `Issue ${index + 1}`,
    url: `https://example.com/o/r/issues/${index + 1}`,
    state: "open",
    updatedAt: "2026-09-16T08:00:00Z",
    labels: [],
    assignees: [],
    draft: false,
    repo: "o/r",
  }));
}

describe("inbox list completeness", () => {
  let rows = 0;

  beforeEach(() => {
    clearInboxCache();
    rows = 0;
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "git_github_repositories") return ["o/r"];
      if (command === "git_github_work_items") return githubRows(rows);
      if (command === "jira_status") return { connected: false };
      if (command.endsWith("_status")) return { connected: false };
      throw new Error(`Unexpected command: ${command}`);
    });
  });

  it("names the native page size per state", () => {
    expect(inboxReadReachedLimit(39, { state: "open" })).toBe(false);
    expect(inboxReadReachedLimit(40, { state: "open" })).toBe(true);
    expect(inboxReadReachedLimit(99, { state: "all" })).toBe(false);
    expect(inboxReadReachedLimit(100, { state: "all" })).toBe(true);
  });

  it("flags GitHub as limited only when a read came back full", async () => {
    rows = 40;
    const full = await listInboxItems(projects, query);
    expect(full.limited).toEqual(["github"]);
    expect(peekInboxList(projects, query)?.limited).toEqual(["github"]);

    clearInboxCache();
    rows = 3;
    const short = await listInboxItems(projects, query);
    expect(short.limited).toBeUndefined();
  });

  it("flags Linear, GitLab and Azure DevOps on full batches without adding short batches together", async () => {
    const linearRows = (count: number, hiddenCount = 0) =>
      Array.from({ length: count }, (_, index) => ({
        provider: "linear",
        kind: "linear",
        id: `lin-${index + 1}`,
        identifier: `ENG-${index + 1}`,
        number: index + 1,
        title: `Linear ${index + 1}`,
        url: `https://linear.app/acme/issue/ENG-${index + 1}`,
        state: "In Progress",
        stateType: "started",
        updatedAt: "2026-09-16T08:00:00Z",
        labels: [],
        assignees: [],
        draft: false,
        repo: "",
        teamId: index < hiddenCount ? "team-hidden" : "team-visible",
        teamName: index < hiddenCount ? "Hidden" : "Visible",
        projectId: "",
        projectName: "",
        projectPath: "",
      }));
    const repoRows = (kind: "issue" | "pr", repo: string, count: number, offset = 0) =>
      Array.from({ length: count }, (_, index) => ({
        kind,
        number: offset + index + 1,
        title: `${repo} ${kind} ${offset + index + 1}`,
        url: `https://example.com/${repo}/${kind}/${offset + index + 1}`,
        state: "open",
        updatedAt: "2026-09-16T08:00:00Z",
        labels: [],
        assignees: [],
        draft: false,
        repo,
        attentionReason: "",
      }));

    let linearCount = 40;
    let linearHidden = 35;
    let gitlabIssueCount = 20;
    let gitlabPrCount = 20;
    let gitlabPrFails = false;
    let azureIssueCount = 40;
    let azurePrCount = 0;
    let azureTodoCount = 40;

    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      switch (command) {
        case "git_github_repositories":
          return [];
        case "jira_status":
          return { connected: false };
        case "linear_status":
          return { connected: true };
        case "linear_list_teams":
          return [
            { id: "team-visible", key: "VIS", name: "Visible" },
            { id: "team-hidden", key: "HID", name: "Hidden" },
          ];
        case "linear_list_issues":
          return linearRows(linearCount, linearHidden);
        case "gitlab_status":
          return { connected: true, url: "https://gitlab.example.com" };
        case "gitlab_repo":
          return "acme/gl";
        case "gitlab_list_work_items":
          if (payload.kind === "pr") {
            if (gitlabPrFails) throw new Error("MR read failed");
            return repoRows("pr", "acme/gl", gitlabPrCount);
          }
          return repoRows("issue", "acme/gl", gitlabIssueCount);
        case "gitlab_list_todos":
          return payload.kind === "issue" ? repoRows("issue", "acme/gl", gitlabIssueCount) : [];
        case "azure_devops_status":
          return { connected: true, url: "https://dev.azure.com/acme", organization: "acme" };
        case "azure_devops_repo":
          return "proj/ado";
        case "azure_devops_list_work_items":
          return payload.kind === "issue"
            ? repoRows("issue", "proj/ado", azureIssueCount)
            : repoRows("pr", "proj/ado", azurePrCount);
        case "azure_devops_list_todos":
          return payload.kind === "issue" ? repoRows("issue", "proj/ado", azureTodoCount) : [];
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });

    // Open state (limit 40):
    // - Linear returns 40 raw rows (35 hidden -> 5 visible): MUST be limited!
    // - GitLab returns 20 issues + 20 PRs = 40 total across two short jobs: MUST NOT be limited!
    // - Azure DevOps returns 40 issues + 0 PRs: MUST be limited!
    const openQuery = {
      assignedToMe: false,
      state: "open" as const,
      search: "",
      githubKinds: [] as const,
      linearHiddenTeamIds: ["team-hidden"],
    };
    const progressLimited: (InboxProvider[] | undefined)[] = [];
    const openResult = await listInboxItems(projects, openQuery, {
      onProgress: (result) => progressLimited.push(result.limited),
    });
    expect(openResult.items.filter((item) => item.provider === "linear")).toHaveLength(5);
    expect(openResult.limited).toEqual(["linear", "azuredevops"]);
    expect(peekInboxList(projects, openQuery)?.limited).toEqual(["linear", "azuredevops"]);
    expect(progressLimited.at(-1)).toEqual(["linear", "azuredevops"]);
    const renderStatus = async (count: number, limited: boolean) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      try {
        await act(async () =>
          root.render(createElement(InboxCollectionStatus, { count, limited, partial: false })),
        );
        return host.textContent ?? "";
      } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
      }
    };
    expect(await renderStatus(5, openResult.limited?.includes("linear") ?? false)).toContain(
      "5+ items",
    );
    expect(await renderStatus(40, openResult.limited?.includes("gitlab") ?? false)).toBe("");

    // Boundary 39 (open): none limited.
    clearInboxCache();
    linearCount = 39;
    linearHidden = 0;
    gitlabIssueCount = 39;
    gitlabPrCount = 0;
    azureIssueCount = 39;
    const belowOpen = await listInboxItems(projects, openQuery);
    expect(belowOpen.limited).toBeUndefined();

    // State "all" (limit 100): 99 is not limited, 100 is limited (even when sibling rejects).
    clearInboxCache();
    const allQuery = { ...openQuery, state: "all" as const, linearHiddenTeamIds: [] };
    linearCount = 99;
    gitlabIssueCount = 100;
    gitlabPrFails = true;
    azureIssueCount = 99;
    const allResult = await listInboxItems(projects, allQuery);
    expect(allResult.limited).toEqual(["gitlab"]);
    expect(allResult.errors.gitlab).toContain("MR read failed");

    // Assigned todos: full batch (40) flags Azure DevOps while short GitLab batch (39) does not.
    clearInboxCache();
    gitlabPrFails = false;
    linearCount = 10;
    gitlabIssueCount = 39;
    azureTodoCount = 40;
    const assignedQuery = { ...openQuery, assignedToMe: true, linearHiddenTeamIds: [] };
    const assignedResult = await listInboxItems(projects, assignedQuery);
    expect(assignedResult.limited).toEqual(["azuredevops"]);
    expect(peekInboxList(projects, assignedQuery)?.limited).toEqual(["azuredevops"]);
  });
});
