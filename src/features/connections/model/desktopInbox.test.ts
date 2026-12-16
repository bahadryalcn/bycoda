import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_INBOX_ACTIVE_MS,
  DESKTOP_LIVE_MS,
  executeDesktopInboxOperation,
  runDesktopLiveTick,
  type DesktopInboxRunner,
  type DesktopLivePayload,
} from "./desktopLive";
import {
  clearRemoteInboxReadCache,
  readRemoteInboxList,
  REMOTE_INBOX_LIST_FRESH_MS,
  REMOTE_INBOX_PROVIDERS_FRESH_MS,
  REMOTE_INBOX_READ_FRESH_MS,
} from "./desktopInboxOperation";
import { saveExperimentalFeature } from "../../settings/public/experimentalFeatures";

function withExperimentalInboxProviders<T>(run: () => Promise<T>): Promise<T> {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
      clear: () => {
        data.clear();
      },
      key: (index: number) => [...data.keys()][index] ?? null,
      get length() {
        return data.size;
      },
    },
    configurable: true,
  });
  saveExperimentalFeature("inbox-gitlab", true);
  saveExperimentalFeature("inbox-azuredevops", true);
  saveExperimentalFeature("inbox-linear", true);
  return run().finally(() => {
    data.clear();
  });
}

describe("native desktop inbox heartbeat runner", () => {
  beforeEach(() => {
    clearRemoteInboxReadCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearRemoteInboxReadCache();
    globalThis.localStorage?.clear();
  });

  it("shares only status for enabled messaging services with managed MCP discovery", () =>
    withExperimentalInboxProviders(async () => {
      saveExperimentalFeature("messaging-email", true);
      const invoke = vi.fn(async (command: string) =>
        command === "messaging_list_accounts"
          ? [
              { provider: "email", connected: false },
              { provider: "email", connected: true, identity: "private" },
              { provider: "teams", connected: true },
            ]
          : { connected: false },
      );
      const result = await executeDesktopInboxOperation(
        { action: "providers", managed: true },
        { invoke, list: vi.fn() },
      );
      expect(result).toContainEqual({ provider: "email", connected: true });
      expect(JSON.stringify(result)).not.toContain("private");
      expect(JSON.stringify(result)).not.toContain("teams");
      expect(
        JSON.stringify(
          await executeDesktopInboxOperation({ action: "providers" }, { invoke, list: vi.fn() }),
        ),
      ).not.toContain("email");
    }));
  it("skips disabled experimental providers by default", async () => {
    const invoke = vi.fn().mockResolvedValue({ connected: true });
    const result = await executeDesktopInboxOperation(
      { action: "providers" },
      { invoke, list: vi.fn() },
    );
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "git_github_status",
      "jira_status",
    ]);
    expect(result).toEqual([
      { provider: "github", connected: true },
      { provider: "gitlab", connected: false, experimental: true, experimentalDisabled: true },
      { provider: "azuredevops", connected: false, experimental: true, experimentalDisabled: true },
      { provider: "linear", connected: false, experimental: true, experimentalDisabled: true },
      { provider: "jira", connected: true },
    ]);
  });

  it("dispatches Jira images only through the native approval permit", async () => {
    const invoke = vi.fn().mockResolvedValue({ outcome: "submitted" });
    const permit = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const deadline = Date.now() + 30_000;
    const result = await executeDesktopInboxOperation(
      {
        action: "jira-comment-images",
        item: {
          provider: "jira",
          kind: "jira",
          number: 7,
          repo: "",
          projectPath: "/project",
          identifier: "ENG-7",
        },
        cwd: "/project",
        imageRoot: "/worktree",
        body: "Verified",
        images: [{ path: "screen.png", sha256: "a".repeat(64) }],
        permit,
      },
      { invoke, list: vi.fn() },
      deadline,
    );
    expect(result).toEqual({ outcome: "submitted" });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("jira_agent_comment_with_images", {
      permit,
      deadline,
    });
  });
  it("reuses existing provider commands and returns only connection state", async () =>
    withExperimentalInboxProviders(async () => {
      const invoke = vi.fn().mockResolvedValue({ connected: true, token: "never-forward" });
      const result = await executeDesktopInboxOperation(
        { action: "providers" },
        { invoke, list: vi.fn() },
      );
      expect(invoke.mock.calls.map(([command]) => command)).toEqual([
        "git_github_status",
        "gitlab_status",
        "azure_devops_status",
        "linear_status",
        "jira_status",
      ]);
      expect(result).toEqual([
        { provider: "github", connected: true },
        { provider: "gitlab", connected: true, experimental: true },
        { provider: "azuredevops", connected: true, experimental: true },
        { provider: "linear", connected: true, experimental: true },
        { provider: "jira", connected: true },
      ]);
      expect(JSON.stringify(result)).not.toContain("never-forward");
    }));
  it("limits discovery to the requested providers", async () => {
    const list = vi.fn().mockResolvedValue({
      items: [{ provider: "jira" }, { provider: "linear" }],
      errors: { jira: "slow", linear: "down" },
    });
    const result = await executeDesktopInboxOperation(
      {
        action: "list",
        projects: [{ path: "/project" }],
        query: { assignedToMe: false, state: "open", search: "", providers: ["jira"] },
      },
      { invoke: vi.fn(), list },
    );
    expect(list).toHaveBeenCalledWith(
      [{ path: "/project" }],
      {
        assignedToMe: false,
        state: "open",
        search: "",
        onlyProviders: ["jira"],
        githubKinds: [],
      },
      undefined,
    );
    expect(result).toEqual({ items: [{ provider: "jira" }], errors: { jira: "slow" } });
  });
  it("keeps the filter dimensions the phone's Inbox filters use on each listed item", async () =>
    withExperimentalInboxProviders(async () => {
      const jira = {
        provider: "jira",
        teamId: "10001",
        teamName: "Platform",
        assignees: [{ login: "Ada", accountId: "acc-1" }],
      };
      const linear = { provider: "linear", teamId: "t1", projectId: "p1", projectName: "Launch" };
      const list = vi.fn().mockResolvedValue({ items: [jira, linear], errors: {} });
      const result = await executeDesktopInboxOperation(
        {
          action: "list",
          projects: [{ path: "/project" }],
          query: { assignedToMe: false, state: "all", search: "" },
        },
        { invoke: vi.fn(), list },
      );
      expect(result).toEqual({ items: [jira, linear], errors: {} });
    }));
  it("passes only the owner's explicit refresh on, never as a provider query field", async () => {
    const list = vi.fn().mockResolvedValue({ items: [], errors: {} });
    await executeDesktopInboxOperation(
      {
        action: "list",
        projects: [{ path: "/project" }],
        query: { assignedToMe: true, state: "all", search: "x", refresh: true },
      },
      { invoke: vi.fn(), list },
    );
    expect(list).toHaveBeenCalledWith(
      [{ path: "/project" }],
      { assignedToMe: true, state: "all", search: "x", onlyProviders: ["github", "jira"] },
      { refresh: true },
    );
  });
  it("answers a phone list from a recent cache and reads providers on refresh or a miss", async () => {
    const read = vi.fn().mockResolvedValue("fresh");
    const cache = (fresh: boolean, cached: string | null) => ({
      fresh: vi.fn(() => fresh),
      peek: vi.fn(() => cached),
      read,
    });
    const hit = cache(true, "cached");
    expect(await readRemoteInboxList(hit, "q")).toBe("cached");
    expect(hit.fresh).toHaveBeenCalledWith("q", REMOTE_INBOX_LIST_FRESH_MS);
    expect(read).not.toHaveBeenCalled();
    expect(await readRemoteInboxList(cache(true, "cached"), "q", { refresh: true })).toBe("fresh");
    expect(await readRemoteInboxList(cache(false, "old"), "q")).toBe("fresh");
    expect(await readRemoteInboxList(cache(true, null), "q")).toBe("fresh");
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("continues session controls while provider work is slow, and executes a claimed job once", async () => {
    let finish!: () => void;
    const native = new Promise<unknown>((resolve) => {
      finish = () => resolve({ body: "Details", author: "Owner" });
    });
    const inbox: DesktopInboxRunner = {
      invoke: vi.fn(() => native),
      list: vi.fn(),
      running: new Set(),
      results: new Map(),
    };
    const job = {
      id: "job-1",
      operation: {
        action: "details" as const,
        cwd: "/project",
        item: {
          provider: "github" as const,
          kind: "issue" as const,
          number: 1,
          repo: "owner/repo",
          projectPath: "/project",
        },
      },
    };
    const request = vi.fn().mockResolvedValue({
      inbox: { jobs: [job], acked: [] },
    });
    const deps = {
      request,
      inbox,
      beat: {},
    };
    await runDesktopLiveTick(deps);
    expect(inbox.running.has("job-1")).toBe(true);
    await runDesktopLiveTick(deps);
    expect(inbox.invoke).toHaveBeenCalledTimes(1);
    finish();
    await native;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(inbox.results.get("job-1")).toMatchObject({ result: { body: "Details" } });
  });
  it("invalidates notes on first known revision and changed revisions", async () => {
    const onNotesChanged = vi.fn();
    const inbox: DesktopInboxRunner = {
      invoke: vi.fn(),
      list: vi.fn(),
      running: new Set(),
      results: new Map(),
      onNotesChanged,
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce({ notesRevision: 100 })
      .mockResolvedValueOnce({ notesRevision: 100 })
      .mockResolvedValueOnce({ notesRevision: 101 });
    let time = 0;
    const deps = {
      request,
      inbox,
      beat: {},
      now: () => time,
    };
    await runDesktopLiveTick(deps);
    time += 6_000;
    await runDesktopLiveTick(deps);
    time += 6_000;
    await runDesktopLiveTick(deps);
    expect(onNotesChanged).toHaveBeenCalledTimes(2);
  });

  it("caches non-list reads with TTL, deduplicates in-flight reads, and bounds cache to 100 entries", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(1_000_000);
    const pr = {
      provider: "github" as const,
      kind: "pr" as const,
      number: 7,
      repo: "Owner/Repo",
      projectPath: "C:\\Project\\",
    };
    const prNormalized = {
      provider: "github" as const,
      kind: "pr" as const,
      number: 7,
      repo: "owner/repo",
      projectPath: "c:/project",
    };
    let resolveDetails!: (value: unknown) => void;
    const invoke = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDetails = resolve;
          }),
      )
      .mockResolvedValue({ fresh: true });
    const runner = { invoke, list: vi.fn() };

    const first = executeDesktopInboxOperation(
      { action: "details", item: pr, cwd: "C:\\Project\\" },
      runner,
    );
    const second = executeDesktopInboxOperation(
      { action: "details", item: prNormalized, cwd: "c:/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    resolveDetails({ body: "Cached body" });
    await expect(Promise.all([first, second])).resolves.toEqual([
      { body: "Cached body" },
      { body: "Cached body" },
    ]);

    expect(
      await executeDesktopInboxOperation(
        { action: "details", item: prNormalized, cwd: "c:/project" },
        runner,
      ),
    ).toEqual({ body: "Cached body" });
    expect(invoke).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(REMOTE_INBOX_READ_FRESH_MS + 1);
    expect(
      await executeDesktopInboxOperation(
        { action: "details", item: pr, cwd: "C:\\Project\\" },
        runner,
      ),
    ).toEqual({ fresh: true });
    expect(invoke).toHaveBeenCalledTimes(2);

    invoke.mockClear();
    await executeDesktopInboxOperation({ action: "providers" }, runner);
    await executeDesktopInboxOperation({ action: "providers" }, runner);
    expect(invoke).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(REMOTE_INBOX_PROVIDERS_FRESH_MS + 1);
    await executeDesktopInboxOperation({ action: "providers" }, runner);
    expect(invoke).toHaveBeenCalledTimes(4);

    // Bounded to 100 entries (LRU): inserting 101 unique items evicts the first one.
    clearRemoteInboxReadCache();
    invoke.mockClear();
    for (let n = 1; n <= 101; n++) {
      await executeDesktopInboxOperation(
        {
          action: "details",
          item: { ...prNormalized, number: n },
          cwd: "/project",
        },
        runner,
      );
    }
    expect(invoke).toHaveBeenCalledTimes(101);
    await executeDesktopInboxOperation(
      { action: "details", item: { ...prNormalized, number: 101 }, cwd: "/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(101);
    await executeDesktopInboxOperation(
      { action: "details", item: { ...prNormalized, number: 1 }, cwd: "/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(102);
  });

  it("invalidates cached and in-flight item reads on writes including Jira board mutations", async () => {
    const pr = {
      provider: "github" as const,
      kind: "pr" as const,
      number: 12,
      repo: "owner/repo",
      projectPath: "/project",
    };
    const otherPr = { ...pr, number: 13 };
    let resolveSlow!: (value: unknown) => void;
    const invoke = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockResolvedValue({ ok: true });
    const runner = { invoke, list: vi.fn(), jira: vi.fn().mockResolvedValue({ moved: true }) };

    // In-flight read started before a write must neither be joined afterward nor populate cache.
    const staleInFlight = executeDesktopInboxOperation(
      { action: "details", item: pr, cwd: "/project" },
      runner,
    );
    await executeDesktopInboxOperation(
      { action: "comment", item: pr, cwd: "/project", body: "New comment" },
      runner,
    );
    resolveSlow({ body: "Stale" });
    expect(await staleInFlight).toEqual({ body: "Stale" });
    await executeDesktopInboxOperation({ action: "details", item: pr, cwd: "/project" }, runner);
    expect(invoke).toHaveBeenCalledTimes(3);

    const writeOps: Parameters<typeof executeDesktopInboxOperation>[0][] = [
      { action: "comment", item: pr, cwd: "/project", body: "hi" },
      { action: "pr-action", item: pr, cwd: "/project", prAction: "ready" },
      {
        action: "review",
        item: pr,
        cwd: "/project",
        commitId: "a".repeat(40),
        event: "APPROVE",
        body: "",
        comments: [],
      },
      {
        action: "reaction",
        item: pr,
        cwd: "/project",
        mode: "add",
        subjectId: "IC_1",
        content: "HEART",
      },
      { action: "labels", item: pr, cwd: "/project", mode: "add", names: ["bug"] },
      { action: "reviewers", item: pr, cwd: "/project", mode: "request", logins: ["alice"] },
    ];
    await executeDesktopInboxOperation(
      { action: "thread", item: otherPr, cwd: "/project" },
      runner,
    );
    const otherCallsBefore = invoke.mock.calls.length;
    for (const writeOp of writeOps) {
      await executeDesktopInboxOperation(
        { action: "labels", item: pr, cwd: "/project", mode: "list", names: [] },
        runner,
      );
      const beforeWrite = invoke.mock.calls.length;
      await executeDesktopInboxOperation(
        { action: "labels", item: pr, cwd: "/project", mode: "list", names: [] },
        runner,
      );
      expect(invoke).toHaveBeenCalledTimes(beforeWrite);
      await executeDesktopInboxOperation(writeOp, runner, Date.now() + 30_000);
      await executeDesktopInboxOperation(
        { action: "labels", item: pr, cwd: "/project", mode: "list", names: [] },
        runner,
      );
      expect(invoke).toHaveBeenCalledTimes(beforeWrite + 2);
    }
    // Unrelated PR stayed cached across all writes above.
    const beforeOther = invoke.mock.calls.length;
    await executeDesktopInboxOperation(
      { action: "thread", item: otherPr, cwd: "/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(beforeOther);
    expect(otherCallsBefore).toBeGreaterThan(0);

    // Jira reads invalidated by jira-comment-images, jira-board-transition, and jira-board-move.
    const jiraItem = {
      provider: "jira" as const,
      kind: "jira" as const,
      number: 7,
      repo: "",
      projectPath: "/project",
      identifier: "ENG-7",
    };
    const countBeforeJira = invoke.mock.calls.length;
    await executeDesktopInboxOperation(
      { action: "details", item: jiraItem, cwd: "/project" },
      runner,
    );
    await executeDesktopInboxOperation(
      {
        action: "jira-comment-images",
        item: jiraItem,
        cwd: "/project",
        imageRoot: "/project",
        body: "img",
        images: [],
        permit: "p",
      },
      runner,
    );
    await executeDesktopInboxOperation(
      { action: "details", item: jiraItem, cwd: "/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(countBeforeJira + 3);

    await executeDesktopInboxOperation(
      {
        action: "jira-board-transition",
        cwd: "/project",
        snapshotId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        key: "ENG-7",
        transitionId: "5",
      },
      runner,
    );
    await executeDesktopInboxOperation(
      { action: "details", item: jiraItem, cwd: "/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(countBeforeJira + 4);

    await executeDesktopInboxOperation(
      {
        action: "jira-board-move",
        cwd: "/project",
        snapshotId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        key: "ENG-7",
        target: "board",
      },
      runner,
    );
    await executeDesktopInboxOperation(
      { action: "details", item: jiraItem, cwd: "/project" },
      runner,
    );
    expect(invoke).toHaveBeenCalledTimes(countBeforeJira + 5);
  });

  it("executes record-bundle concurrently through the read cache and isolates partial errors safely", async () => {
    const pr = {
      provider: "github" as const,
      kind: "pr" as const,
      number: 42,
      repo: "owner/repo",
      projectPath: "/project",
    };
    const invoke = vi.fn(async (command: string): Promise<unknown> => {
      if (command === "git_github_work_item_details") return { body: "PR body" };
      if (command === "git_github_work_item_thread") return { comments: [], truncated: false };
      if (command === "git_github_pr_checks") throw new Error("Bearer secret-value failed");
      throw new Error(`unexpected ${command}`);
    });
    const runner = { invoke, list: vi.fn() };
    const first = await executeDesktopInboxOperation(
      { action: "record-bundle", item: pr, cwd: "/project", includeChecks: true },
      runner,
    );
    expect(first).toEqual({
      details: { body: "PR body" },
      thread: { comments: [], truncated: false },
      errors: { checks: "Error: Bearer … failed" },
    });
    expect(invoke).toHaveBeenCalledTimes(3);

    // Cached details and thread are reused; only the failed checks call runs again.
    invoke.mockImplementation(async (command: string) => {
      if (command === "git_github_pr_checks") return [{ name: "ci", status: "success" }];
      throw new Error(`should have hit cache for ${command}`);
    });
    const second = await executeDesktopInboxOperation(
      { action: "record-bundle", item: pr, cwd: "/project", includeChecks: true },
      runner,
    );
    expect(second).toEqual({
      details: { body: "PR body" },
      thread: { comments: [], truncated: false },
      checks: [{ name: "ci", status: "success" }],
    });
    expect(invoke).toHaveBeenCalledTimes(4);

    // Non-PR items omit checks even when includeChecks is true.
    invoke.mockClear();
    invoke.mockImplementation(async (command: string) => ({ command }));
    const issueResult = await executeDesktopInboxOperation(
      {
        action: "record-bundle",
        item: { ...pr, kind: "issue", number: 99 },
        cwd: "/project",
        includeChecks: true,
      },
      runner,
    );
    expect(issueResult).toEqual({
      details: { command: "git_github_work_item_details" },
      thread: { command: "git_github_work_item_thread" },
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("batches up to 6 inbox replies per heartbeat, uses 600ms/60s cadence, and signals finished replies", async () => {
    expect(DESKTOP_LIVE_MS).toBe(600);
    expect(DESKTOP_INBOX_ACTIVE_MS).toBe(60_000);
    const inbox: DesktopInboxRunner = {
      invoke: vi.fn().mockResolvedValue({ ok: true }),
      list: vi.fn(),
      running: new Set(),
      results: new Map(
        Array.from({ length: 8 }, (_, index) => [
          `job-${index}`,
          { id: `job-${index}`, result: { index } },
        ]),
      ),
    };
    const sentCounts: number[] = [];
    let time = 10_000;
    const beat: { inboxActiveUntil?: number; idleAt?: number } = {};
    const onInboxResult = vi.fn();
    const request = vi.fn(async (payload: DesktopLivePayload) => {
      const ids = payload.inbox?.replies?.map((reply) => reply.id) ?? [];
      sentCounts.push(ids.length);
      return {
        inbox: {
          acked: ids,
          jobs:
            sentCounts.length === 2
              ? [
                  {
                    id: "job-new",
                    operation: { action: "providers" as const },
                  },
                ]
              : [],
        },
      };
    });

    await runDesktopLiveTick({ request, inbox, beat, now: () => time, onInboxResult });
    expect(sentCounts).toEqual([6]);
    expect(inbox.results.size).toBe(2);
    expect(beat.inboxActiveUntil).toBe(10_000 + 60_000);

    time += 600;
    await runDesktopLiveTick({ request, inbox, beat, now: () => time, onInboxResult });
    expect(sentCounts).toEqual([6, 2]);
    await vi.waitFor(() => expect(onInboxResult).toHaveBeenCalledTimes(1));
    expect(inbox.results.has("job-new")).toBe(true);

    // Remains active for 60s even when idle so follow-up requests do not stall on idle gap.
    time += 45_000;
    await runDesktopLiveTick({ request, inbox, beat, now: () => time, onInboxResult });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
