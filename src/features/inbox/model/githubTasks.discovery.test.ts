import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  clearInboxCache,
  listInboxItems,
  uniqueInboxProjects,
  type InboxQuery,
} from "./githubTasks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
const query = { assignedToMe: false, state: "open" as const, search: "" };
const missingDirectory =
  "Cannot open working directory: Sistem belirtilen dosyayı bulamıyor. (os error 2)";

beforeEach(() => {
  clearInboxCache();
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "git_github_repositories") {
        const cwd = (args as { cwd: string }).cwd;
        if (cwd === "G:/plain")
          throw new Error("fatal: not a git repository (or any of the parent directories): .git");
        if (cwd === "G:/no-remote") throw new Error("no git remotes found");
        if (cwd === "G:/gitlab")
          throw new Error(
            "none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`",
          );
        if (cwd === "G:/signed-out")
          throw new Error("To get started with GitHub CLI, please run:  gh auth login");
        if (cwd === "G:/gone") throw new Error("The directory name is invalid. (os error 267)");
        if (cwd === "G:/denied") throw new Error("Access is denied. (os error 5)");
        if (cwd === "G:/offline") throw new Error("error connecting to api.github.com");
        return ["acme/web"] as never;
      }
      if (command === "git_github_work_items") return [] as never;
      return { connected: false } as never;
    });
});

it("does not send remote machine paths to local GitHub discovery", async () => {
  await listInboxItems([{ path: "remote://mac/Users/dev/web" }, { path: "G:/web" }], query);
  const paths = vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === "git_github_repositories")
    .map(([, args]) => (args as { cwd: string }).cwd);
  expect(paths).toEqual(["G:/web"]);
});

it("ignores ineligible remembered folders while keeping operational failures visible", async () => {
  const result = await listInboxItems(
    [
      "G:/plain",
      "G:/no-remote",
      "G:/gitlab",
      "G:/signed-out",
      "G:/gone",
      "G:/denied",
      "G:/offline",
      "G:/web",
    ].map((path) => ({
      path,
    })),
    query,
  );
  expect(result.errors.github).toBe(
    "G:/denied: Access is denied. (os error 5)\nG:/offline: error connecting to api.github.com",
  );
});

it.each([
  missingDirectory,
  "Cannot open working directory: The system cannot find the path specified. (os error 3)",
])("skips a missing remembered checkout without marking the list partial: %s", async (error) => {
  const workItem = { number: 42, repo: "acme/web", kind: "issue" };
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "git_github_repositories") {
      const cwd = (args as { cwd: string }).cwd;
      if (cwd === "G:/tradings") throw error;
      return ["acme/web"] as never;
    }
    if (command === "git_github_work_items") return [workItem] as never;
    return { connected: false } as never;
  });

  const result = await listInboxItems([{ path: "G:/tradings" }, { path: "G:/web" }], {
    ...query,
    githubKinds: ["issue"],
  });

  expect(result.errors).toEqual({});
  expect(result.items).toEqual([
    expect.objectContaining({ ...workItem, projectPath: "G:/web", provider: "github" }),
  ]);
});

it("drops a checkout that disappears after discovery and rediscovers it when restored", async () => {
  const projects = [{ path: "G:/tradings" }];
  const issueQuery: InboxQuery = { ...query, githubKinds: ["issue"] };
  const item = { number: 42, repo: "acme/web", kind: "issue" };
  let exists = true;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "git_github_repositories") {
      if (!exists) throw missingDirectory;
      return ["acme/web"] as never;
    }
    if (command === "git_github_work_items") {
      if (!exists) throw missingDirectory;
      return [item] as never;
    }
    return { connected: false } as never;
  });

  expect((await listInboxItems(projects, issueQuery)).items).toHaveLength(1);
  exists = false;
  const missing = await listInboxItems(projects, issueQuery, { force: true });
  expect(missing.errors).toEqual({});
  expect(missing.items).toEqual([]);

  exists = true;
  vi.mocked(invoke).mockClear();
  const restored = await listInboxItems(projects, issueQuery, { force: true });
  expect(restored.items).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith("git_github_repositories", { cwd: "G:/tradings" });
});

it("deduplicates Windows checkout variants without folding POSIX case", () => {
  expect(
    uniqueInboxProjects([
      { path: "G:/Work/Web" },
      { path: "g:\\work\\web\\" },
      { path: "/work/Web" },
      { path: "/work/web" },
    ]),
  ).toEqual([{ path: "G:/Work/Web" }, { path: "/work/Web" }, { path: "/work/web" }]);
});

it("keeps missing executables, authentication and invalid provider responses visible", async () => {
  for (const error of [
    "The system cannot find the file specified. (os error 2)",
    "Cannot open working directory: Access is denied. (os error 5)",
    "gh auth login required",
    "GitHub did not return a repository",
    "spawn gh ENOENT",
  ]) {
    clearInboxCache();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "git_github_repositories") throw new Error(error);
      return { connected: false } as never;
    });
    const result = await listInboxItems([{ path: "G:/web" }], query);
    expect(result.errors.github).toBe(`G:/web: ${error}`);
  }
});

it("rediscovers a folder after a remote is added instead of caching an empty candidate", async () => {
  await listInboxItems([{ path: "G:/no-remote" }], query);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "git_github_repositories") return ["acme/new"] as never;
    if (command === "git_github_work_items") return [] as never;
    return { connected: false } as never;
  });
  const result = await listInboxItems([{ path: "G:/no-remote" }], query, { force: true });
  expect(result.errors).toEqual({});
  expect(invoke).toHaveBeenCalledWith(
    "git_github_work_items",
    expect.objectContaining({ repo: "acme/new" }),
  );
});
