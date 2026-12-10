// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import type { ManagedWorkspace, WorkspacePolicy } from "./contracts";
import {
  isNewWorkspaceSession,
  needsSessionWorkspace,
  prepareSessionWorkspace,
  prepareSessionWorkspaceDetailed,
  sessionWorktreeSnapshot,
} from "./sessionWorkspace";
import {
  getWorkspaceCapabilities,
  requireWorkspaceCapability,
  workspaceRequest,
  resolveWorkspaceContext,
} from "./workspaceClient";
import { saveAdditionalDirs } from "../../projects/model/additionalDirs";
import { clearConversation } from "../../sessions/model/clearConversation";

const listWorktrees = vi.hoisted(() => vi.fn());
vi.mock("../../source-control/public/worktrees", () => ({ listWorktrees }));
vi.mock("./workspaceClient", () => ({
  WORKSPACE_CREATION_V2: "workspaces.creation.v2",
  getWorkspaceCapabilities: vi.fn(async () => ["workspaces.policy.v1", "workspaces.managed.v1"]),
  resolveWorkspaceContext: vi.fn(async () => ({
    cwd: "/project",
    projectId: "project-id",
    environmentId: "environment",
    machineId: "machine",
  })),
  requireWorkspaceCapability: vi.fn(async () => {}),
  workspaceRequest: vi.fn(),
}));
const policy: WorkspacePolicy = {
  defaultMode: "worktree",
  integrationBranchRef: "refs/heads/main",
  pinned: false,
  root: null,
  retention: {
    active: "never",
    idle: "never",
    finished: "never",
    merged: "never",
    abandoned: "never",
  },
  disk: { budgetBytes: 100, minimumFreeBytes: 20, warningRatio: 0.8 },
};
const session = { ...newSession("codex", "/project"), id: "session-id" };
const workspace: ManagedWorkspace = {
  id: "managed-id",
  repositoryId: "repository",
  projectId: "project-id",
  environmentId: "environment",
  owner: { kind: "session", id: session.id },
  path: "/worktrees/wt-managed-id",
  branchRef: "refs/heads/bycoda/s/feature-managed-id",
  baseRef: "refs/heads/main",
  baseCommit: "baseline-sha",
  targetBranchRef: "refs/heads/main",
  state: "idle",
  directoryState: "present",
  revision: 1,
  lastActivityAt: 1,
  pinned: false,
};
afterEach(() => {
  vi.useRealTimers();
  (console.warn as Partial<{ mockRestore: () => void }>).mockRestore?.();
});
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.policy.v1",
    "workspaces.managed.v1",
  ]);
  vi.mocked(requireWorkspaceCapability).mockResolvedValue(undefined);
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "projects.workspacePolicy.get")
      return { revision: 1, resolved: { policy, appliedScopes: ["host"] } } as never;
    if (method === "workspaces.prepare")
      return { workspace, operationId: "create-operation" } as never;
    throw new Error(`Unexpected method ${method}`);
  });
});

it("prepares an explicit local Host workspace using its durable owner context instead of resolving by cwd", async () => {
  const owned = {
    ...session,
    workspaceMode: "worktree" as const,
    hostBinding: {
      kind: "local-host" as const,
      machineId: "machine",
      environmentId: "environment",
      projectId: "project-id",
      sessionId: session.id,
      authorityGeneration: null,
      created: false,
    },
  };
  await expect(prepareSessionWorkspace(owned)).resolves.toEqual(workspace);
  expect(resolveWorkspaceContext).not.toHaveBeenCalled();
  expect(workspaceRequest).toHaveBeenCalledWith(
    "workspaces.prepare",
    expect.objectContaining({
      owner: { kind: "session", id: session.id },
      projectId: "project-id",
    }),
    expect.objectContaining({
      cwd: "/project",
      environmentId: "environment",
      machineId: "machine",
      ownerProjectId: "project-id",
    }),
  );
});

it("prepares a new session from project policy using authoritative IDs and a stable retry key", async () => {
  expect(isNewWorkspaceSession(session)).toBe(true);
  expect(needsSessionWorkspace(session)).toBe(true);
  await expect(prepareSessionWorkspace(session)).resolves.toEqual(workspace);
  await prepareSessionWorkspace(session);
  const requests = vi
    .mocked(workspaceRequest)
    .mock.calls.filter(([method]) => method === "workspaces.prepare");
  expect(requests).toHaveLength(2);
  expect(requests[0]?.[1]).toMatchObject({
    projectId: "project-id",
    environmentId: "environment",
    owner: { kind: "session", id: session.id },
    baseRef: "refs/heads/main",
  });
  expect(requests[1]?.[1]).toEqual(requests[0]?.[1]);
  expect(requests[0]?.[1]).not.toHaveProperty("choice");
});

it("skips managed workspace admission for a new projectless session", async () => {
  const projectless = newSession("codex", "~");
  expect(projectless.workspaceMode).toBeUndefined();
  expect(needsSessionWorkspace(projectless)).toBe(false);
  await expect(prepareSessionWorkspace(projectless)).resolves.toBeNull();
  expect(getWorkspaceCapabilities).not.toHaveBeenCalled();
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("ignores restored workspace preparation on a projectless session", async () => {
  const projectless = newSession("codex", "~");
  projectless.blocks = [
    { id: "failed", role: "user", text: "First send", workspacePreparationPending: true },
  ];
  expect(needsSessionWorkspace(projectless)).toBe(false);
  expect(needsSessionWorkspace({ ...projectless, workspaceMode: "worktree" })).toBe(false);
  await expect(prepareSessionWorkspace(projectless)).resolves.toBeNull();
  expect(getWorkspaceCapabilities).not.toHaveBeenCalled();
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("keeps established conversations in their existing checkout", async () => {
  const old = {
    ...session,
    blocks: [{ id: "turn", role: "user" as const, text: "Existing conversation" }],
  };
  expect(needsSessionWorkspace(old)).toBe(false);
  await expect(prepareSessionWorkspace(old)).resolves.toBeNull();
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("re-resolves Automatic after failed preparation survives a persisted user turn", async () => {
  const retry = JSON.parse(
    JSON.stringify({
      ...session,
      blocks: [
        { id: "failed", role: "user", text: "First send", workspacePreparationPending: true },
      ],
    }),
  );
  expect(needsSessionWorkspace(retry)).toBe(true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(workspaceRequest).mockRejectedValueOnce(new Error("Policy temporarily unavailable"));
  // An unreadable policy is a retryable error: it must not silently bypass the worktree policy.
  await expect(prepareSessionWorkspace(retry)).rejects.toThrow("Policy temporarily unavailable");
  vi.mocked(workspaceRequest).mockResolvedValueOnce({
    revision: 1,
    resolved: { policy: { ...policy, defaultMode: "current" }, appliedScopes: ["host"] },
  } as never);
  await expect(prepareSessionWorkspace(retry)).resolves.toBeNull();
  expect(vi.mocked(workspaceRequest).mock.calls.map(([method]) => method)).toEqual([
    "projects.workspacePolicy.get",
    "projects.workspacePolicy.get",
  ]);
});

it("keeps explicit Current and Worktree choices while a preparation is unresolved", async () => {
  const pending = {
    ...session,
    blocks: [
      { id: "failed", role: "user" as const, text: "Retry", workspacePreparationPending: true },
    ],
  };
  await expect(
    prepareSessionWorkspace({ ...pending, workspaceMode: "current" }),
  ).resolves.toBeNull();
  expect(workspaceRequest).not.toHaveBeenCalled();
  await expect(prepareSessionWorkspace({ ...pending, workspaceMode: "worktree" })).resolves.toEqual(
    workspace,
  );
  expect(workspaceRequest).toHaveBeenLastCalledWith(
    "workspaces.prepare",
    expect.objectContaining({ choice: { defaultMode: "worktree" } }),
    expect.anything(),
  );
});

it("retains a legacy current checkout after clear and persistence reload", async () => {
  const legacy = {
    ...session,
    blocks: [{ id: "turn", role: "user" as const, text: "Existing conversation" }],
  };
  expect(needsSessionWorkspace(legacy)).toBe(false);
  const cleared = JSON.parse(JSON.stringify(clearConversation(legacy)));
  expect(cleared.id).toBe(legacy.id);
  expect(cleared.blocks).toEqual([]);
  expect(cleared.workspaceMode).toBe("current");
  expect(needsSessionWorkspace(cleared)).toBe(false);
  await expect(prepareSessionWorkspace(cleared)).resolves.toBeNull();
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("preserves explicit worktree migration and a fresh blank session across clear", () => {
  expect(needsSessionWorkspace(clearConversation(session))).toBe(true);
  const migration = clearConversation({
    ...session,
    workspaceMode: "worktree",
    blocks: [{ id: "turn", role: "user" as const, text: "Existing conversation" }],
  });
  expect(migration.workspaceMode).toBe("worktree");
  expect(needsSessionWorkspace(migration)).toBe(true);
});

it("honors current-checkout policy and explicit worktree override without creating a fallback", async () => {
  vi.mocked(workspaceRequest).mockImplementation(async (method) =>
    method === "projects.workspacePolicy.get"
      ? ({
          revision: 1,
          resolved: { policy: { ...policy, defaultMode: "current" }, appliedScopes: ["project"] },
        } as never)
      : ({ workspace, operationId: "created" } as never),
  );
  await expect(prepareSessionWorkspace(session)).resolves.toBeNull();
  expect(
    vi.mocked(workspaceRequest).mock.calls.filter(([method]) => method === "workspaces.prepare"),
  ).toHaveLength(0);
  await expect(
    prepareSessionWorkspace({ ...session, workspaceMode: "worktree", worktreeBase: "release" }),
  ).resolves.toEqual(workspace);
  expect(workspaceRequest).toHaveBeenLastCalledWith(
    "workspaces.prepare",
    expect.objectContaining({ choice: { defaultMode: "worktree" }, baseRef: "release" }),
    expect.anything(),
  );
});

it("refuses an older Host for an explicit worktree before any workspace mutation", async () => {
  vi.mocked(requireWorkspaceCapability).mockRejectedValue(new Error("Update bycoda Host"));
  await expect(prepareSessionWorkspace({ ...session, workspaceMode: "worktree" })).rejects.toThrow(
    "Update bycoda Host",
  );
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("does not guess the current checkout when an Automatic session cannot verify the Host", async () => {
  vi.mocked(requireWorkspaceCapability).mockRejectedValue(new Error("Update bycoda Host"));
  await expect(prepareSessionWorkspace(session)).rejects.toThrow("Update bycoda Host");
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("fails with a readable retry error when the policy read hangs", async () => {
  vi.useFakeTimers();
  vi.mocked(getWorkspaceCapabilities).mockReturnValue(new Promise<string[]>(() => {}));
  const result = expect(prepareSessionWorkspace(session)).rejects.toThrow("taking too long");
  await vi.advanceTimersByTimeAsync(25_000);
  await result;
  vi.useRealTimers();
});

it("keeps preparation failures as errors and rejects a workspace belonging to another session", async () => {
  vi.mocked(workspaceRequest).mockImplementation(async (method) =>
    method === "projects.workspacePolicy.get"
      ? ({ revision: 1, resolved: { policy, appliedScopes: ["host"] } } as never)
      : ({
          workspace: { ...workspace, owner: { kind: "session", id: "another-session" } },
          operationId: "create",
        } as never),
  );
  await expect(prepareSessionWorkspace(session)).rejects.toThrow("preparation is incomplete");
});

it("does not create another workspace for an already managed session", async () => {
  await expect(
    prepareSessionWorkspace({ ...session, workspaceId: "managed-id" } as typeof session),
  ).resolves.toBeNull();
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("uses current by default when a known legacy Host has no policy capability", async () => {
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([]);
  await expect(prepareSessionWorkspace(session)).resolves.toBeNull();
  expect(requireWorkspaceCapability).not.toHaveBeenCalled();
  expect(workspaceRequest).not.toHaveBeenCalled();
});

it("rejects explicit worktree before preparation if remote managed creation is unavailable", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(prepareSessionWorkspace(session, false)).resolves.toBeNull();
  await expect(
    prepareSessionWorkspace({ ...session, workspaceMode: "worktree" }, false),
  ).rejects.toThrow("Update bycoda to create managed sessions");
  expect(
    vi.mocked(workspaceRequest).mock.calls.some(([method]) => method === "workspaces.prepare"),
  ).toBe(false);
});

const repo = (root: string) => ({ worktrees: [{ path: root }] });

it("sends git-repository extras and the remote base to a creation-v2 Host and maps the worktrees", async () => {
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.policy.v1",
    "workspaces.managed.v1",
    "workspaces.creation.v2",
  ]);
  saveAdditionalDirs("/project", ["/project/sub", "/other/api", "/other/notes"]);
  listWorktrees.mockImplementation(async (dir: string) => {
    if (dir === "/other/api") return repo("/other/api");
    throw new Error("fatal: not a git repository");
  });
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "projects.workspacePolicy.get")
      return { revision: 1, resolved: { policy, appliedScopes: ["host"] } } as never;
    return {
      workspace,
      operationId: "op",
      extraWorktrees: { "/other/api": "/worktrees/api" },
      baseSource: "local",
    } as never;
  });
  const result = await prepareSessionWorkspaceDetailed(
    { ...session, workspaceMode: "worktree", worktreeBaseRemote: true },
    true,
    { progressId: "progress" },
  );
  expect(result.extraWorktrees).toEqual({ "/other/api": "/worktrees/api" });
  expect(result.baseSource).toBe("local");
  const sent = vi
    .mocked(workspaceRequest)
    .mock.calls.find(([method]) => method === "workspaces.prepare")?.[1];
  expect(sent).toMatchObject({
    repositories: ["/other/api"],
    baseFromRemote: true,
    progressId: "progress",
  });
});

it("omits the creation fields on a legacy Host without extras", async () => {
  await prepareSessionWorkspaceDetailed({ ...session, workspaceMode: "worktree" }, true, {
    progressId: "progress",
  });
  const sent = vi
    .mocked(workspaceRequest)
    .mock.calls.find(([method]) => method === "workspaces.prepare")?.[1];
  expect(sent).not.toHaveProperty("repositories");
  expect(sent).not.toHaveProperty("baseFromRemote");
  expect(sent).not.toHaveProperty("progressId");
});

it("repeats the frozen repositories and slug when the choice or title changes before a retry", async () => {
  listWorktrees.mockImplementation(async (dir: string) => ({ worktrees: [{ path: dir }] }));
  saveAdditionalDirs("/project", ["/other"]);
  const first = { ...session, title: "First title", workspaceMode: "worktree" as const };
  const snapshot = sessionWorktreeSnapshot(first);
  expect(snapshot).toEqual({ worktreeRepositories: ["/other"], worktreeSlug: "First title" });
  // The project's choice and the title change after the timed-out attempt.
  saveAdditionalDirs("/project", ["/third"]);
  const retry = { ...first, title: "Renamed", ...snapshot };
  expect(sessionWorktreeSnapshot(retry)).toEqual(snapshot);
  await prepareSessionWorkspaceDetailed(retry);
  expect(workspaceRequest).toHaveBeenCalledWith(
    "workspaces.prepare",
    expect.objectContaining({ slug: "First title", repositories: ["/other"] }),
    expect.anything(),
  );
});

it("invokes onProgressStart only right before workspaces.prepare on a v2 Host", async () => {
  const events: string[] = [];
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.policy.v1",
    "workspaces.managed.v1",
    "workspaces.creation.v2",
  ]);
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    events.push(method);
    if (method === "projects.workspacePolicy.get")
      return { revision: 1, resolved: { policy, appliedScopes: ["host"] } } as never;
    return { workspace, operationId: "op" } as never;
  });
  await prepareSessionWorkspaceDetailed({ ...session, workspaceMode: "worktree" }, true, {
    progressId: "progress-v2",
    onProgressStart: (id) => events.push(`progress:${id}`),
  });
  expect(events).toEqual([
    "projects.workspacePolicy.get",
    "progress:progress-v2",
    "workspaces.prepare",
  ]);

  // Policy resolving to current checkout never starts progress polling.
  const onCurrentStart = vi.fn();
  vi.mocked(workspaceRequest).mockResolvedValueOnce({
    revision: 1,
    resolved: { policy: { ...policy, defaultMode: "current" }, appliedScopes: ["project"] },
  } as never);
  await expect(
    prepareSessionWorkspaceDetailed(session, true, {
      progressId: "progress-current",
      onProgressStart: onCurrentStart,
    }),
  ).resolves.toMatchObject({ workspace: null, outcome: "current" });
  expect(onCurrentStart).not.toHaveBeenCalled();

  // Legacy Hosts without creation-v2 never start progress polling.
  const onLegacyStart = vi.fn();
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.policy.v1",
    "workspaces.managed.v1",
  ]);
  await prepareSessionWorkspaceDetailed({ ...session, workspaceMode: "worktree" }, true, {
    progressId: "progress-legacy",
    onProgressStart: onLegacyStart,
  });
  expect(onLegacyStart).not.toHaveBeenCalled();
});
