import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearInboxCache,
  listInboxItems,
  type GithubTaskKind,
  type GithubWorkItem,
} from "./githubTasks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../settings/public/experimentalFeatures", () => ({
  isInboxProviderEnabled: () => true,
}));

function workItem(repo: string, kind: GithubTaskKind) {
  return {
    kind,
    number: 10,
    title: `${kind} item`,
    url: `https://example.com/${repo}/${kind}/10`,
    state: "open",
    updatedAt: "2026-09-16T08:00:00Z",
    labels: [{ name: "bug", color: "ff0000" }],
    assignees: [{ login: "maya", avatarUrl: "https://example.com/maya.png" }],
    draft: kind === "pr",
    repo,
    attentionReason: "assigned",
  } satisfies GithubWorkItem & { attentionReason: string };
}

describe.each([
  {
    provider: "gitlab",
    commandPrefix: "gitlab",
    nonMatchError: "No GitLab remote matches the configured host",
  },
  {
    provider: "azuredevops",
    commandPrefix: "azure_devops",
    nonMatchError: "No Azure DevOps remote matches the configured organization",
  },
] as const)("$provider inbox fetching", ({ provider, commandPrefix, nonMatchError }) => {
  const list = vi.fn(async ({ kind }: { kind: GithubTaskKind }) => [workItem("", kind)]);
  let connected: boolean;
  const projects = [
    { path: "/tmp/first/" },
    { path: "/tmp/first" },
    { path: "/tmp/second" },
    { path: "/tmp/missing" },
    { path: "/tmp/blank" },
  ];
  const query = { assignedToMe: false, state: "open", search: "" } as const;

  beforeEach(() => {
    clearInboxCache();
    connected = true;
    list.mockReset();
    list.mockImplementation(async ({ kind }) => [workItem("", kind)]);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "git_github_repositories") return ["github/repo"];
      if (command === "git_github_work_items") return [];
      if (command === `${commandPrefix}_status`) return { connected };
      if (
        command === "linear_status" ||
        command === "jira_status" ||
        command === "gitlab_status" ||
        command === "azure_devops_status"
      ) {
        return { connected: false };
      }
      if (command === `${commandPrefix}_repo`) {
        const { cwd } = args as { cwd: string };
        if (cwd === "/tmp/first") return " acme/web ";
        if (cwd === "/tmp/second") return "ACME/WEB";
        if (cwd === "/tmp/blank") return "  ";
        throw new Error(nonMatchError);
      }
      if (
        command === `${commandPrefix}_list_work_items` ||
        command === `${commandPrefix}_list_todos`
      ) {
        return list(args as { kind: GithubTaskKind });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
  });

  it.each(["open", "all"] as const)(
    "fetches %s items once per repository using the first checkout",
    async (state) => {
      const result = await listInboxItems(projects, { ...query, state });

      expect(result).toEqual({
        items: ["issue", "pr"].map((kind) => ({
          ...workItem("", kind as GithubTaskKind),
          repo: "acme/web",
          projectPath: "/tmp/first",
          provider,
        })),
        errors: {},
      });
      expect(list).toHaveBeenCalledTimes(2);
      for (const kind of ["issue", "pr"]) {
        expect(invoke).toHaveBeenCalledWith(`${commandPrefix}_list_work_items`, {
          cwd: "/tmp/first",
          kind,
          assignedToMe: false,
          state,
          limit: state === "all" ? 100 : undefined,
        });
      }
      expect(invoke).not.toHaveBeenCalledWith(`${commandPrefix}_list_todos`, expect.anything());
      expect(
        vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === `${commandPrefix}_repo`),
      ).toHaveLength(4);
    },
  );

  it.each(["open", "all"] as const)(
    "fetches %s assigned items globally and matches local checkouts ignoring case",
    async (state) => {
      list.mockImplementation(async ({ kind }) => [
        workItem(kind === "issue" ? "ACME/WEB" : "other/remote", kind),
      ]);

      const result = await listInboxItems(projects, {
        ...query,
        assignedToMe: true,
        state,
      });

      expect(result).toEqual({
        items: [
          { ...workItem("other/remote", "pr"), provider, projectPath: "" },
          {
            ...workItem("ACME/WEB", "issue"),
            provider,
            projectPath: "/tmp/first",
          },
        ],
        errors: {},
      });
      expect(list).toHaveBeenCalledTimes(2);
      for (const kind of ["issue", "pr"]) {
        expect(invoke).toHaveBeenCalledWith(`${commandPrefix}_list_todos`, {
          kind,
          limit: state === "all" ? 100 : undefined,
        });
      }
      expect(invoke).not.toHaveBeenCalledWith(
        `${commandPrefix}_list_work_items`,
        expect.anything(),
      );
    },
  );

  it("preserves the repository supplied by a work item", async () => {
    list.mockImplementation(async ({ kind }) => [workItem("canonical/repo", kind)]);

    const result = await listInboxItems(projects, query);

    expect(result.items.map((item) => item.repo)).toEqual(["canonical/repo", "canonical/repo"]);
  });

  it.each([false, true])(
    "keeps a successful batch while reporting the failed sibling kind (assigned: %s)",
    async (assignedToMe) => {
      list.mockImplementation(async ({ kind }) => {
        if (kind === "issue") throw new Error("issues unavailable");
        return [workItem("acme/web", kind)];
      });

      await expect(listInboxItems(projects, { ...query, assignedToMe })).resolves.toEqual({
        items: [
          {
            ...workItem("acme/web", "pr"),
            provider,
            projectPath: "/tmp/first",
          },
        ],
        errors: {
          [provider]: assignedToMe
            ? "Assigned (issue): issues unavailable"
            : "acme/web (issue): issues unavailable",
        },
      });
    },
  );

  it.each([false, true])(
    "reports scoped errors when every fetch fails (assigned: %s)",
    async (assignedToMe) => {
      list.mockImplementation(async ({ kind }) => {
        throw new Error(`${kind} unavailable`);
      });

      const prefix = assignedToMe ? "Assigned" : "acme/web";
      await expect(listInboxItems(projects, { ...query, assignedToMe })).resolves.toEqual({
        items: [],
        errors: {
          [provider]: `${prefix} (issue): issue unavailable\n${prefix} (pr): pr unavailable`,
        },
      });
    },
  );

  it("ignores missing folders, non-Git folders and remote paths without leaving a permanent error", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "git_github_repositories") return ["github/repo"];
      if (command === "git_github_work_items") return [];
      if (command === `${commandPrefix}_status`) return { connected: true };
      if (command.endsWith("_status")) return { connected: false };
      if (command === `${commandPrefix}_repo`) {
        const { cwd } = args as { cwd: string };
        if (cwd === "/tmp/deleted") {
          throw new Error("Cannot open working directory: No such file or directory (os error 2)");
        }
        if (cwd === "/tmp/plain") throw new Error("fatal: not a git repository");
        if (cwd === "/tmp/timeout") {
          throw new Error("Git timed out while reading repository remotes");
        }
        throw new Error(nonMatchError);
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(
      listInboxItems(
        [{ path: "/tmp/deleted" }, { path: "/tmp/plain" }, { path: "remote:office:/srv/app" }],
        query,
      ),
    ).resolves.toEqual({
      items: [],
      errors: {},
    });
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(
          ([cmd, arg]) =>
            cmd === `${commandPrefix}_repo` &&
            (arg as { cwd?: string })?.cwd?.startsWith("remote:"),
        ),
    ).toBe(false);

    await expect(listInboxItems([{ path: "/tmp/timeout" }], query)).resolves.toEqual({
      items: [],
      errors: { [provider]: "/tmp/timeout: Git timed out while reading repository remotes" },
    });
  });

  it("returns an empty inbox when no local repositories resolve", async () => {
    await expect(listInboxItems([{ path: "/tmp/missing" }], query)).resolves.toEqual({
      items: [],
      errors: {},
    });
    expect(list).not.toHaveBeenCalled();
  });

  it("fetches assigned items even without local projects", async () => {
    list.mockImplementation(async ({ kind }) => [workItem("other/remote", kind)]);

    const result = await listInboxItems([], { ...query, assignedToMe: true });

    expect(result.items).toEqual(
      ["issue", "pr"].map((kind) => ({
        ...workItem("other/remote", kind as GithubTaskKind),
        provider,
        projectPath: "",
      })),
    );
    expect(result.errors).toEqual({});
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("skips disconnected providers", async () => {
    connected = false;

    await expect(listInboxItems(projects, query)).resolves.toEqual({
      items: [],
      errors: {},
    });
    expect(list).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith(`${commandPrefix}_repo`, expect.anything());
  });
});

describe("provider-scoped inbox reads", () => {
  beforeEach(() => {
    clearInboxCache();
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command.endsWith("_status")) return { connected: true };
      if (command === "git_github_repositories") return ["acme/web"];
      if (command === "git_github_work_items") return [workItem("acme/web", "issue")];
      throw new Error(`Unexpected command: ${command}`);
    });
  });

  it("never contacts a provider that was not asked for", async () => {
    const result = await listInboxItems(
      [{ path: "/tmp/project" }],
      {
        assignedToMe: false,
        state: "open",
        search: "",
        githubKinds: ["issue"],
        onlyProviders: ["github"],
      },
      { force: true },
    );
    expect(result.items.map((item) => item.provider)).toEqual(["github"]);
    const commands = vi.mocked(invoke).mock.calls.map(([command]) => command);
    expect(commands.some((command) => /^(linear|jira|gitlab|azure_devops)_/.test(command))).toBe(
      false,
    );
  });
});
