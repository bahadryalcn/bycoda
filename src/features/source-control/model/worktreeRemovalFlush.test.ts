import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  flush: vi.fn<(root?: string) => Promise<void>>(),
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  hostRequest: vi.fn<(method: string, params?: unknown, fresh?: boolean) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => mocks.invoke(command, args),
  isTauri: () => false,
}));
vi.mock("../../files/public/editorDraftFlush", () => ({
  flushEditorDrafts: (root?: string) => mocks.flush(root),
}));
vi.mock("../../connections/public/localHost", () => ({
  ensureLocalHostProject: async () => ({ id: "project" }),
  isLocalProjectCwd: () => true,
  localHostRequest: (method: string, params?: unknown, fresh?: boolean) =>
    mocks.hostRequest(method, params, fresh),
  localHostSessionRows: () => [],
  refreshLocalHostSessions: async () => undefined,
}));
vi.mock("../../../platform/tauri/fs", () => ({
  invokeWorkspace: vi.fn(),
  notifyGitChanged: vi.fn(),
  resolveProjectLocation: vi.fn(),
}));

import { removeOrchestrationWorktree, removeWorktree, reviewWorktreeRemoval } from "./worktrees";

const FLUSH_FAILED = "Close the files and terminals open in this worktree first.";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.flush.mockResolvedValue(undefined);
});

describe("worktree removal hands pending editor text to the Host first", () => {
  it("never removes while the flush fails (orchestration, reviewed and plain removal)", async () => {
    mocks.flush.mockRejectedValue(new Error("Host unreachable"));
    await expect(removeOrchestrationWorktree("/repo", "/repo-wt")).rejects.toThrow(FLUSH_FAILED);
    await expect(removeWorktree("/repo", "/repo-wt")).rejects.toThrow(FLUSH_FAILED);
    await expect(reviewWorktreeRemoval("/repo", "/repo-wt")).rejects.toThrow(FLUSH_FAILED);
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.hostRequest).not.toHaveBeenCalled();
    // Only files open in the removed worktree can stop it.
    expect(mocks.flush.mock.calls).toEqual([["/repo-wt"], ["/repo-wt"], ["/repo-wt"]]);
  });

  it("flushes before the native orchestration removal runs", async () => {
    const order: string[] = [];
    mocks.flush.mockImplementation(async () => void order.push("flush"));
    mocks.invoke.mockImplementation(async (command) => {
      order.push(command);
      return { sessionIds: [], projectCwd: "/repo" };
    });
    await removeOrchestrationWorktree("/repo", "/repo-wt");
    expect(order).toEqual(["flush", "git_orchestration_worktree_remove"]);
  });

  describe("a removal the owner reviewed", () => {
    const reviewed = {
      projectCwd: "/repo",
      commonDir: "/repo/.git",
      path: "/repo-wt",
      branch: "b",
      head: "h",
      status: "",
      unpushed: 0,
      sessionIds: ["one", "two"],
      hasTerminals: false,
      hasAgents: false,
    };
    const remove = (current: Record<string, unknown>) => {
      mocks.hostRequest.mockImplementation(async (method) =>
        method === "git.worktreeRemovalReview"
          ? { ...reviewed, ...current, token: "host-token" }
          : { sessionIds: [], projectCwd: "/repo" },
      );
      return removeWorktree("/repo", "/repo-wt", false, true, reviewed);
    };
    const removals = () =>
      mocks.hostRequest.mock.calls.filter(([method]) => method === "git.worktreeRemove");

    it("uses the Host's token while the worktree is as approved", async () => {
      await remove({ commonDir: "C:/repo/.git", sessionIds: ["two", "one"] });
      expect(removals()).toMatchObject([
        ["git.worktreeRemove", { token: "host-token", force: false }, true],
      ]);
    });

    it.each([
      { head: "newer" },
      { branch: "other" },
      { status: " M a.ts\0" },
      { unpushed: 1 },
      { path: "/repo-other" },
      { sessionIds: ["one"] },
    ])("removes nothing when the worktree changed after approval: %j", async (changed) => {
      await expect(remove(changed)).rejects.toThrow("Worktree changed");
      expect(removals()).toEqual([]);
    });
  });

  it("reports unsaved editor text from the Host in the review", async () => {
    mocks.invoke.mockResolvedValue({
      projectCwd: "/repo",
      commonDir: "/repo/.git",
      path: "/repo-wt",
      branch: "b",
      head: "h",
      status: "",
      unpushed: 0,
      sessionIds: [],
      hasTerminals: false,
      hasAgents: false,
    });
    mocks.hostRequest.mockResolvedValue({
      sessions: [],
      hasAgents: false,
      hasTerminals: false,
      openBuffers: [{ documentId: "d", path: "/repo-wt/a.ts" }],
    });
    expect(await reviewWorktreeRemoval("/repo", "/repo-wt")).toMatchObject({
      hasUnsavedEditors: true,
    });
    mocks.hostRequest.mockResolvedValue({
      sessions: [],
      hasAgents: false,
      hasTerminals: false,
      openBuffers: [],
    });
    expect(await reviewWorktreeRemoval("/repo", "/repo-wt")).toMatchObject({
      hasUnsavedEditors: false,
    });
  });
});
