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
