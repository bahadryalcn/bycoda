import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import {
  clearInboxCache,
  hydrateInboxList,
  inboxListIsFresh,
  listInboxItems,
  peekInboxList,
  type InboxItem,
  type InboxQuery,
} from "./githubTasks";
import { noteWorkItemMutation } from "./workItemReads";

const snapshots = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  purge: vi.fn(),
  fence: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../settings/public/experimentalFeatures", () => ({
  isInboxProviderEnabled: () => true,
}));
vi.mock("./inboxSnapshots", () => ({
  readInboxSnapshot: snapshots.read,
  saveInboxSnapshot: snapshots.save,
  purgeInboxSnapshots: snapshots.purge,
  inboxSnapshotFence: snapshots.fence,
}));

const projects = [{ path: "/tmp/app" }];
const query = {
  assignedToMe: false,
  state: "open",
  search: "",
  githubKinds: [],
  jiraHiddenProjectIds: [],
  linearHiddenTeamIds: [],
} as const satisfies InboxQuery;

function jiraItem(title: string): InboxItem {
  return {
    kind: "jira",
    number: 42,
    title,
    url: "https://example.atlassian.net/browse/ENG-42",
    state: "To Do",
    updatedAt: "2026-12-01T00:00:00Z",
    labels: [],
    assignees: [],
    draft: false,
    repo: "",
    projectPath: "",
    provider: "jira",
    identifier: "ENG-42",
    id: "10042",
  };
}

let jiraReads = 0;
let jiraFails = false;

beforeEach(() => {
  clearInboxCache();
  jiraReads = 0;
  jiraFails = false;
  for (const mock of Object.values(snapshots)) mock.mockReset();
  snapshots.fence.mockReturnValue(Promise.resolve(7));
  snapshots.save.mockResolvedValue(undefined);
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    switch (command) {
      case "git_github_repositories":
        return [];
      case "jira_status":
        return { connected: true, site: "example.atlassian.net", email: "a@example.test" };
      case "linear_status":
      case "gitlab_status":
      case "azure_devops_status":
        return { connected: false, url: "" };
      case "jira_list_issue_page":
        jiraReads += 1;
        if (jiraFails) throw new Error("offline");
        return {
          issues: [
            {
              provider: "jira",
              kind: "jira",
              id: "10042",
              identifier: "ENG-42",
              number: 42,
              title: "From network",
              url: "https://example.atlassian.net/browse/ENG-42",
              state: "To Do",
              stateType: "new",
              teamId: "1",
              teamName: "Eng",
              updatedAt: "2026-12-02T00:00:00Z",
              labels: [],
              assignees: [],
            },
          ],
          nextPageToken: null,
        };
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });
});

it("clearing the cache purges the protected snapshots", () => {
  clearInboxCache();
  expect(snapshots.purge).toHaveBeenCalledTimes(1);
});

it("a cold scope shows its snapshot without counting it as a fresh read", async () => {
  snapshots.read.mockResolvedValue({ items: [jiraItem("From snapshot")], errors: {} });
  const hydrated = await hydrateInboxList(projects, query);
  expect(hydrated?.items.map((item) => item.title)).toEqual(["From snapshot"]);
  expect(peekInboxList(projects, query)?.items[0]?.title).toBe("From snapshot");
  expect(inboxListIsFresh(projects, query)).toBe(false);
  const result = await listInboxItems(projects, query, { snapshot: true });
  expect(jiraReads).toBe(1);
  expect(result.items.map((item) => item.title)).toEqual(["From network"]);
  expect(snapshots.save).toHaveBeenCalledTimes(1);
  const [scope, paths, saved, fence] = snapshots.save.mock.calls[0]!;
  expect(typeof scope).toBe("string");
  expect(paths).toEqual(["/tmp/app"]);
  expect(saved.items.map((item: InboxItem) => item.title)).toEqual(["From network"]);
  expect(await fence).toBe(7);
});

it("a snapshot never replaces a list that is already loaded", async () => {
  await listInboxItems(projects, query);
  snapshots.read.mockResolvedValue({ items: [jiraItem("From snapshot")], errors: {} });
  expect(await hydrateInboxList(projects, query)).toBeNull();
  expect(snapshots.read).not.toHaveBeenCalled();
  expect(peekInboxList(projects, query)?.items[0]?.title).toBe("From network");
});

it("a cache clear during the snapshot read drops it", async () => {
  let finish: (value: unknown) => void = () => undefined;
  snapshots.read.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const hydrating = hydrateInboxList(projects, query);
  clearInboxCache();
  finish({ items: [jiraItem("Old account")], errors: {} });
  expect(await hydrating).toBeNull();
  expect(peekInboxList(projects, query)).toBeNull();
});

it("keeps showing the snapshot rows of a provider whose read fails", async () => {
  snapshots.read.mockResolvedValue({ items: [jiraItem("From snapshot")], errors: {} });
  await hydrateInboxList(projects, query);
  jiraFails = true;
  const result = await listInboxItems(projects, query, { snapshot: true });
  expect(snapshots.save).not.toHaveBeenCalled();
  expect(result.errors.jira).toContain("offline");
  expect(result.items.map((item) => item.title)).toEqual(["From snapshot"]);
});

it("only the visible collection persists its list", async () => {
  await listInboxItems(projects, query);
  expect(snapshots.save).not.toHaveBeenCalled();
  expect(snapshots.fence).not.toHaveBeenCalled();
});

it("a provider write makes every cached list due without dropping its rows", async () => {
  await listInboxItems(projects, query);
  expect(inboxListIsFresh(projects, query)).toBe(true);
  await listInboxItems(projects, query);
  expect(jiraReads).toBe(1);
  noteWorkItemMutation();
  expect(inboxListIsFresh(projects, query)).toBe(false);
  expect(peekInboxList(projects, query)?.items).toHaveLength(1);
  await listInboxItems(projects, query);
  expect(jiraReads).toBe(2);
});

it("reports GitLab and Azure DevOps partial failures without saving partial snapshots or resurrecting healthy deletions", async () => {
  const multiProjects = [{ path: "/tmp/repo-a" }, { path: "/tmp/repo-b" }, { path: "/tmp/other" }];
  let gitlabPrFails = false;
  let gitlabRepoBFails = false;
  let gitlabRepoADeleted = false;
  let gitlabDiscoveryTimeout = false;
  let azurePrFails = false;
  let azureDiscoveryTimeout = false;

  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    switch (command) {
      case "git_github_repositories":
        return [];
      case "jira_status":
      case "linear_status":
        return { connected: false };
      case "gitlab_status":
        return { connected: true, url: "https://gitlab.example.com" };
      case "azure_devops_status":
        return { connected: true, url: "https://dev.azure.com/acme", organization: "acme" };
      case "gitlab_repo":
        if (payload.cwd === "/tmp/repo-a") return "acme/repo-a";
        if (payload.cwd === "/tmp/repo-b") {
          if (gitlabDiscoveryTimeout)
            throw new Error("Git timed out while reading repository remotes");
          return "acme/repo-b";
        }
        throw new Error("No GitLab remote matches the configured host");
      case "azure_devops_repo":
        if (payload.cwd === "/tmp/repo-a") {
          if (azureDiscoveryTimeout)
            throw new Error("Git timed out while reading repository remotes");
          return "proj/repo-a";
        }
        throw new Error("No Azure DevOps remote matches the configured organization");
      case "gitlab_list_work_items":
        if (payload.cwd === "/tmp/repo-a" && payload.kind === "issue") {
          const rows = [
            {
              kind: "issue",
              number: 1,
              title: "GL A Issue 1",
              url: "https://gitlab.example.com/acme/repo-a/-/issues/1",
              state: "open",
              updatedAt: "2026-12-03T00:00:00Z",
              labels: [],
              assignees: [],
              draft: false,
              repo: "acme/repo-a",
              attentionReason: "",
            },
          ];
          if (!gitlabRepoADeleted) {
            rows.push({
              kind: "issue",
              number: 2,
              title: "GL A Closed Later",
              url: "https://gitlab.example.com/acme/repo-a/-/issues/2",
              state: "open",
              updatedAt: "2026-12-02T00:00:00Z",
              labels: [],
              assignees: [],
              draft: false,
              repo: "acme/repo-a",
              attentionReason: "",
            });
          }
          return rows;
        }
        if (payload.cwd === "/tmp/repo-a" && payload.kind === "pr") {
          if (gitlabPrFails) throw new Error("GitLab MR rate limited");
          return [
            {
              kind: "pr",
              number: 10,
              title: "GL A MR 10",
              url: "https://gitlab.example.com/acme/repo-a/-/merge_requests/10",
              state: "open",
              updatedAt: "2026-12-03T00:00:00Z",
              labels: [],
              assignees: [],
              draft: false,
              repo: "acme/repo-a",
              attentionReason: "",
            },
          ];
        }
        if (payload.cwd === "/tmp/repo-b" && payload.kind === "issue") {
          if (gitlabRepoBFails) throw new Error("GitLab repo-b offline");
          return [
            {
              kind: "issue",
              number: 20,
              title: "GL B Issue 20",
              url: "https://gitlab.example.com/acme/repo-b/-/issues/20",
              state: "open",
              updatedAt: "2026-12-01T00:00:00Z",
              labels: [],
              assignees: [],
              draft: false,
              repo: "acme/repo-b",
              attentionReason: "",
            },
          ];
        }
        return [];
      case "azure_devops_list_work_items":
        if (payload.kind === "issue") {
          return [
            {
              kind: "issue",
              number: 5,
              title: "ADO Issue 5",
              url: "https://dev.azure.com/acme/proj/_workitems/edit/5",
              state: "open",
              updatedAt: "2026-12-03T00:00:00Z",
              labels: [],
              assignees: [],
              draft: false,
              repo: "proj/repo-a",
              attentionReason: "",
            },
          ];
        }
        if (azurePrFails) throw new Error("Azure DevOps PR timeout");
        return [
          {
            kind: "pr",
            number: 6,
            title: "ADO PR 6",
            url: "https://dev.azure.com/acme/proj/_git/repo-a/pullrequest/6",
            state: "open",
            updatedAt: "2026-12-03T00:00:00Z",
            labels: [],
            assignees: [],
            draft: false,
            repo: "proj/repo-a",
            attentionReason: "",
          },
        ];
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });

  // 1. Clean initial load with a normal nonmatching project (/tmp/other) saves snapshot with no errors.
  const initial = await listInboxItems(multiProjects, query, { snapshot: true });
  expect(initial.errors).toEqual({});
  expect(initial.items.map((item) => item.title)).toEqual(
    expect.arrayContaining([
      "GL A Issue 1",
      "GL A Closed Later",
      "GL A MR 10",
      "GL B Issue 20",
      "ADO Issue 5",
      "ADO PR 6",
    ]),
  );
  expect(snapshots.save).toHaveBeenCalledTimes(1);
  snapshots.save.mockClear();

  // 2. Mixed success: healthy repo-a issue drops #2, while repo-a PR, repo-b issue and ADO PR fail.
  gitlabRepoADeleted = true;
  gitlabPrFails = true;
  gitlabRepoBFails = true;
  azurePrFails = true;
  const progressEvents: { errors: Record<string, string | undefined>; titles: string[] }[] = [];
  const partial = await listInboxItems(multiProjects, query, {
    force: true,
    snapshot: true,
    onProgress: (result) =>
      progressEvents.push({
        errors: { ...result.errors },
        titles: result.items.map((item) => item.title),
      }),
  });
  expect(partial.errors.gitlab).toContain("GitLab MR rate limited");
  expect(partial.errors.gitlab).toContain("GitLab repo-b offline");
  expect(partial.errors.azuredevops).toContain("Azure DevOps PR timeout");
  expect(
    progressEvents.some((event) => event.errors.gitlab?.includes("GitLab MR rate limited")),
  ).toBe(true);
  expect(
    progressEvents.some((event) => event.errors.azuredevops?.includes("Azure DevOps PR timeout")),
  ).toBe(true);
  // Healthy repo-a issue updated without resurrecting closed #2; failed sources retained prior rows.
  expect(partial.items.map((item) => item.title)).toContain("GL A Issue 1");
  expect(partial.items.map((item) => item.title)).not.toContain("GL A Closed Later");
  expect(partial.items.map((item) => item.title)).toContain("GL A MR 10");
  expect(partial.items.map((item) => item.title)).toContain("GL B Issue 20");
  expect(partial.items.map((item) => item.title)).toContain("ADO Issue 5");
  expect(partial.items.map((item) => item.title)).toContain("ADO PR 6");
  expect(snapshots.save).not.toHaveBeenCalled();

  // 3. Discovery timeout reports error and retains checkout rows without saving partial snapshot.
  clearInboxCache();
  gitlabPrFails = false;
  gitlabRepoBFails = false;
  azurePrFails = false;
  await listInboxItems(multiProjects, query, { snapshot: true });
  snapshots.save.mockClear();
  gitlabDiscoveryTimeout = true;
  azureDiscoveryTimeout = true;
  const discoveryFailed = await listInboxItems(multiProjects, query, {
    force: true,
    snapshot: true,
  });
  // Cached repo lookups succeed for already-mapped repos unless cache was cleared; clear repo map via cache clear after seeding snapshot.
  expect(discoveryFailed.errors).toEqual({});

  clearInboxCache();
  snapshots.read.mockResolvedValue({
    items: initial.items.filter((item) => item.title !== "GL A Closed Later"),
    errors: {},
  });
  await hydrateInboxList(multiProjects, query);
  snapshots.save.mockClear();
  const timedOut = await listInboxItems(multiProjects, query, { force: true, snapshot: true });
  expect(timedOut.errors.gitlab).toContain("Git timed out while reading repository remotes");
  expect(timedOut.errors.azuredevops).toContain("Git timed out while reading repository remotes");
  expect(timedOut.items.map((item) => item.title)).toContain("GL B Issue 20");
  expect(timedOut.items.map((item) => item.title)).toContain("ADO Issue 5");
  expect(snapshots.save).not.toHaveBeenCalled();

  // 4. Clean retry saves the snapshot again.
  gitlabDiscoveryTimeout = false;
  azureDiscoveryTimeout = false;
  const recovered = await listInboxItems(multiProjects, query, { force: true, snapshot: true });
  expect(recovered.errors).toEqual({});
  expect(snapshots.save).toHaveBeenCalledTimes(1);
});

it("does not fail account-wide GitLab or Azure DevOps todos when local repository mapping fails", async () => {
  const assignedQuery = { ...query, assignedToMe: true } as const;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    switch (command) {
      case "git_github_repositories":
        return [];
      case "jira_status":
      case "linear_status":
        return { connected: false };
      case "gitlab_status":
        return { connected: true, url: "https://gitlab.example.com" };
      case "azure_devops_status":
        return { connected: true, url: "https://dev.azure.com/acme", organization: "acme" };
      case "gitlab_repo":
      case "azure_devops_repo":
        throw new Error("Git timed out while reading repository remotes");
      case "gitlab_list_todos":
        return payload.kind === "issue"
          ? [
              {
                kind: "issue",
                number: 7,
                title: "Assigned GL Todo",
                url: "https://gitlab.example.com/acme/repo/-/issues/7",
                state: "open",
                updatedAt: "2026-12-03T00:00:00Z",
                labels: [],
                assignees: [],
                draft: false,
                repo: "acme/repo",
                attentionReason: "assigned",
              },
            ]
          : [];
      case "azure_devops_list_todos":
        return payload.kind === "pr"
          ? [
              {
                kind: "pr",
                number: 8,
                title: "Assigned ADO PR",
                url: "https://dev.azure.com/acme/proj/_git/repo/pullrequest/8",
                state: "open",
                updatedAt: "2026-12-03T00:00:00Z",
                labels: [],
                assignees: [],
                draft: false,
                repo: "proj/repo",
                attentionReason: "review_requested",
              },
            ]
          : [];
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });

  const result = await listInboxItems(projects, assignedQuery, { snapshot: true });
  expect(result.errors).toEqual({});
  expect(result.items.map((item) => item.title)).toEqual(
    expect.arrayContaining(["Assigned GL Todo", "Assigned ADO PR"]),
  );
  expect(snapshots.save).toHaveBeenCalledTimes(1);
});

it("retains failed GitHub, GitLab and Azure DevOps rows from a snapshot that hydrates after the network read starts", async () => {
  const coldProjects = [{ path: "/tmp/cold-app" }];
  const snapshotItems: InboxItem[] = [
    {
      provider: "github",
      kind: "issue",
      id: "gh-issue-old",
      number: 1,
      title: "GH Old Deleted Issue",
      url: "https://github.com/acme/app/issues/1",
      state: "open",
      updatedAt: "2026-12-01T00:00:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/cold-app",
      repo: "acme/app",
      attentionReason: "",
    },
    {
      provider: "github",
      kind: "pr",
      id: "gh-pr-snap",
      number: 2,
      title: "GH Snapshot PR",
      url: "https://github.com/acme/app/pull/2",
      state: "open",
      updatedAt: "2026-12-01T00:00:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/cold-app",
      repo: "acme/app",
      attentionReason: "",
    },
    {
      provider: "gitlab",
      kind: "issue",
      id: "gl-issue-old",
      number: 3,
      title: "GL Old Deleted Issue",
      url: "https://gitlab.example.com/acme/app/-/issues/3",
      state: "open",
      updatedAt: "2026-12-01T00:00:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/cold-app",
      repo: "acme/app",
      attentionReason: "",
    },
    {
      provider: "gitlab",
      kind: "pr",
      id: "gl-pr-snap",
      number: 4,
      title: "GL Snapshot MR",
      url: "https://gitlab.example.com/acme/app/-/merge_requests/4",
      state: "open",
      updatedAt: "2026-12-01T00:00:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/cold-app",
      repo: "acme/app",
      attentionReason: "",
    },
    {
      provider: "azuredevops",
      kind: "issue",
      id: "ado-issue-old",
      number: 5,
      title: "ADO Old Deleted Issue",
      url: "https://dev.azure.com/acme/proj/_workitems/edit/5",
      state: "open",
      updatedAt: "2026-12-01T00:00:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/cold-app",
      repo: "proj/app",
      attentionReason: "",
    },
    {
      provider: "azuredevops",
      kind: "pr",
      id: "ado-pr-snap",
      number: 6,
      title: "ADO Snapshot PR",
      url: "https://dev.azure.com/acme/proj/_git/app/pullrequest/6",
      state: "open",
      updatedAt: "2026-12-01T00:00:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/cold-app",
      repo: "proj/app",
      attentionReason: "",
    },
  ];

  let releaseNetwork!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseNetwork = resolve;
  });

  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    switch (command) {
      case "jira_status":
      case "linear_status":
        return { connected: false };
      case "gitlab_status":
        return { connected: true, url: "https://gitlab.example.com" };
      case "azure_devops_status":
        return { connected: true, url: "https://dev.azure.com/acme", organization: "acme" };
      case "git_github_repositories":
        return ["acme/app"];
      case "gitlab_repo":
        return "acme/app";
      case "azure_devops_repo":
        return "proj/app";
      case "git_github_work_items":
        await gate;
        if (payload.kind === "pr") throw new Error("GitHub PR offline");
        return [
          {
            kind: "issue",
            number: 11,
            title: "GH Fresh Issue",
            url: "https://github.com/acme/app/issues/11",
            state: "open",
            updatedAt: "2026-12-05T00:00:00Z",
            labels: [],
            assignees: [],
            draft: false,
            repo: "acme/app",
            attentionReason: "",
          },
        ];
      case "gitlab_list_work_items":
        await gate;
        if (payload.kind === "pr") throw new Error("GitLab MR offline");
        return [
          {
            kind: "issue",
            number: 12,
            title: "GL Fresh Issue",
            url: "https://gitlab.example.com/acme/app/-/issues/12",
            state: "open",
            updatedAt: "2026-12-05T00:00:00Z",
            labels: [],
            assignees: [],
            draft: false,
            repo: "acme/app",
            attentionReason: "",
          },
        ];
      case "azure_devops_list_work_items":
        await gate;
        if (payload.kind === "pr") throw new Error("ADO PR offline");
        return [
          {
            kind: "issue",
            number: 13,
            title: "ADO Fresh Issue",
            url: "https://dev.azure.com/acme/proj/_workitems/edit/13",
            state: "open",
            updatedAt: "2026-12-05T00:00:00Z",
            labels: [],
            assignees: [],
            draft: false,
            repo: "proj/app",
            attentionReason: "",
          },
        ];
      default:
        throw new Error(`Unexpected command: ${command}`);
    }
  });

  // Start the network read on a completely cold cache before the snapshot loads.
  const coldQuery = { ...query, githubKinds: ["issue", "pr"] as const } satisfies InboxQuery;
  const inflight = listInboxItems(coldProjects, coldQuery, { snapshot: true });
  snapshots.read.mockResolvedValue({ items: snapshotItems, errors: {} });
  await hydrateInboxList(coldProjects, coldQuery);
  releaseNetwork();

  const result = await inflight;
  expect(result.errors.github).toContain("GitHub PR offline");
  expect(result.errors.gitlab).toContain("GitLab MR offline");
  expect(result.errors.azuredevops).toContain("ADO PR offline");
  const titles = result.items.map((item) => item.title);
  expect(titles).toEqual(
    expect.arrayContaining([
      "GH Fresh Issue",
      "GH Snapshot PR",
      "GL Fresh Issue",
      "GL Snapshot MR",
      "ADO Fresh Issue",
      "ADO Snapshot PR",
    ]),
  );
  // Healthy issue reads must not resurrect deleted snapshot issues.
  expect(titles).not.toContain("GH Old Deleted Issue");
  expect(titles).not.toContain("GL Old Deleted Issue");
  expect(titles).not.toContain("ADO Old Deleted Issue");
  expect(snapshots.save).not.toHaveBeenCalled();
});
