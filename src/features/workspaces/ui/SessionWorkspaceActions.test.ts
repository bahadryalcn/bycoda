// @vitest-environment happy-dom
import { LOADING_DELAY_MS } from "../../../shared/hooks/useDelayedVisible";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSessions, setSessions } from "../../sessions/model/sessionsStore";
import { newSession } from "../../sessions/model/session";
import type { ManagedWorkspace } from "../model/contracts";
import { getWorkspaceCapabilities, workspaceRequest } from "../model/workspaceClient";
import {
  SessionWorkspaceActions,
  TEMPORARY_RELOAD_ATTEMPTS,
  TEMPORARY_RELOAD_MAX_MS,
  TEMPORARY_RELOAD_MS,
} from "./SessionWorkspaceActions";
import { notifyRemoteRecovered } from "../../connections/model/remoteHealth";
import { remotePath } from "../../connections/model/remoteProjects";
import { projectlessMachineProject } from "../../connections/model/sessionMachineTarget";

const connection = vi.hoisted(() => ({ status: "connected", reconnecting: false }));
vi.mock("../../connections/model/useRemoteConnection", () => ({
  useRemoteConnection: () => connection,
}));

vi.mock("../model/workspaceClient", async (importOriginal) => ({
  hasWorkspaceProject: (await importOriginal<typeof import("../model/workspaceClient")>())
    .hasWorkspaceProject,
  getWorkspaceCapabilities: vi.fn(),
  workspaceRequest: vi.fn(),
  workspaceOperationKey: () => "operation",
  resolveWorkspaceContext: async () => ({
    projectId: "project",
    environmentId: "env",
    cwd: "/project",
    machineId: "host",
  }),
}));
const workspace: ManagedWorkspace = {
  id: "workspace",
  projectId: "project",
  repositoryId: "repo",
  environmentId: "env",
  owner: { kind: "session", id: "session" },
  path: "/worktrees/retained",
  branchRef: "refs/heads/bycoda/s/retained",
  baseRef: "refs/heads/main",
  baseCommit: "a".repeat(40),
  targetBranchRef: "refs/heads/main",
  state: "merged",
  directoryState: "removed",
  revision: 7,
  lastActivityAt: 1,
  pinned: false,
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  connection.status = "connected";
  connection.reconnecting = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.managed.v1",
    "workspaces.delivery.v1",
    "workspaces.lifecycle.v1",
  ]);
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) => (method === "workspaces.list" ? [workspace] : workspace) as never,
  );
  setSessions([{ ...newSession("codex", "/project"), id: "session", worktreeCwd: workspace.path }]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  setSessions([]);
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  ["~", "~"],
  ["a projectless machine chat", projectlessMachineProject("env").key],
])("shows no workspace error for a chat without a project (%s)", async (_label, cwd) => {
  setSessions([{ ...newSession("codex", cwd), id: "session", worktreeCwd: "/home/user" }]);
  await act(async () =>
    root.render(createElement(SessionWorkspaceActions, { sessionId: "session", cwd })),
  );
  expect(workspaceRequest).not.toHaveBeenCalled();
  expect(container.textContent).toBe("");
});

it("hydrates the retained managed identity and prevents sending into a removed directory after reload", async () => {
  await act(async () =>
    root.render(createElement(SessionWorkspaceActions, { sessionId: "session", cwd: "/project" })),
  );
  expect(getSessions()[0]).toMatchObject({
    workspaceId: "workspace",
    workspaceRevision: 7,
    worktreeRemoved: true,
    worktreeCwd: workspace.path,
  });
  expect(container.textContent).toContain("Resume");
});

it("reconciles a rematerialized directory without replacing the conversation", async () => {
  const blocks = getSessions()[0].blocks;
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) =>
      (method === "workspaces.list"
        ? [{ ...workspace, directoryState: "present" }]
        : { ...workspace, directoryState: "present" }) as never,
  );
  setSessions((sessions) => sessions.map((session) => ({ ...session, worktreeRemoved: true })));
  await act(async () =>
    root.render(createElement(SessionWorkspaceActions, { sessionId: "session", cwd: "/project" })),
  );
  expect(getSessions()[0].worktreeRemoved).toBe(false);
  expect(getSessions()[0].blocks).toBe(blocks);
});

it("shows one workspace retry after a scoped load failure and recovers from it", async () => {
  vi.mocked(workspaceRequest).mockRejectedValueOnce(
    new Error("Path is outside this machine’s projects"),
  );
  await act(async () =>
    root.render(
      createElement(SessionWorkspaceActions, {
        sessionId: "session",
        cwd: "/project",
      }),
    ),
  );
  expect(container.textContent).toContain("Couldn’t refresh workspace status");
  const details = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Details"),
  );
  await act(async () => details!.click());
  expect(document.body.textContent).toContain("Path is outside this machine’s projects");
  const retries = [...container.querySelectorAll("button")].filter(
    (button) => button.textContent === "Retry workspace",
  );
  expect(retries).toHaveLength(1);
  await act(async () => retries[0].click());
  expect(container.textContent).not.toContain("Retry workspace");
  expect(container.textContent).toContain("Resume");
});

it("reloads quietly after a read cancelled before dispatch instead of showing an error", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // This once stuck as "RPC_WS_CANCELLED: … Retry workspace" during a reconnect.
    vi.mocked(workspaceRequest).mockRejectedValueOnce(
      Object.assign(new Error("Host request was cancelled before dispatch"), {
        code: "RPC_WS_CANCELLED",
      }),
    );
    await act(async () =>
      root.render(
        createElement(SessionWorkspaceActions, { sessionId: "session", cwd: "/project" }),
      ),
    );
    expect(container.textContent).not.toContain("cancelled");
    expect(container.textContent).not.toContain("Retry workspace");
    await act(async () => vi.advanceTimersByTime(TEMPORARY_RELOAD_MS));
    expect(container.textContent).toContain("Resume");
  } finally {
    vi.useRealTimers();
  }
});

it("leaves shared connection recovery to the conversation and reloads only for its machine", async () => {
  connection.status = "disconnected";
  vi.mocked(workspaceRequest).mockRejectedValue(new Error("Machine is unreachable"));
  await act(async () =>
    root.render(
      createElement(SessionWorkspaceActions, {
        sessionId: "session",
        cwd: remotePath("env", "/project"),
      }),
    ),
  );
  expect(container.textContent).toBe("");
  const before = vi.mocked(workspaceRequest).mock.calls.length;
  await act(async () => notifyRemoteRecovered("another-machine"));
  expect(vi.mocked(workspaceRequest).mock.calls).toHaveLength(before);
  connection.status = "connected";
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) => (method === "workspaces.list" ? [workspace] : workspace) as never,
  );
  await act(async () => notifyRemoteRecovered("env"));
  expect(container.textContent).toContain("Resume");
});

it("keeps the workspace actions while the same session reloads, and drops them for another one", async () => {
  const render = (cwd: string) =>
    act(async () =>
      root.render(createElement(SessionWorkspaceActions, { sessionId: "session", cwd })),
    );
  await render(remotePath("env", "/project"));
  expect(container.textContent).toContain("Resume");
  vi.mocked(workspaceRequest).mockImplementation(() => new Promise(() => {}));
  await act(async () => notifyRemoteRecovered("env"));
  expect(container.textContent).toContain("Resume");
  await render(remotePath("env", "/other"));
  expect(container.textContent).not.toContain("Resume");
});

it("backs off temporary read failures and stops after a bounded number of attempts", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(workspaceRequest).mockRejectedValue(
      Object.assign(new Error("Host request was cancelled before dispatch"), {
        code: "RPC_WS_CANCELLED",
      }),
    );
    await act(async () =>
      root.render(
        createElement(SessionWorkspaceActions, { sessionId: "session", cwd: "/project" }),
      ),
    );
    expect(vi.mocked(getWorkspaceCapabilities)).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(TEMPORARY_RELOAD_MS));
    expect(vi.mocked(getWorkspaceCapabilities)).toHaveBeenCalledTimes(2);
    // The second wait is longer than the first.
    await act(async () => vi.advanceTimersByTime(TEMPORARY_RELOAD_MS));
    expect(vi.mocked(getWorkspaceCapabilities)).toHaveBeenCalledTimes(2);
    // Each retry is scheduled only after its rejected read settles, so step the clock per attempt.
    for (let step = 0; step < TEMPORARY_RELOAD_ATTEMPTS; step += 1)
      await act(async () => vi.advanceTimersByTime(TEMPORARY_RELOAD_MAX_MS));
    expect(vi.mocked(getWorkspaceCapabilities)).toHaveBeenCalledTimes(
      TEMPORARY_RELOAD_ATTEMPTS + 1,
    );
    expect(container.textContent).toContain("Retry workspace");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps background workspace discovery quiet until the workspace result", async () => {
  let resolve!: (value: never) => void;
  vi.mocked(workspaceRequest).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await act(async () =>
    root.render(
      createElement(SessionWorkspaceActions, {
        sessionId: "session",
        cwd: "/project",
      }),
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, LOADING_DELAY_MS + 50));
  });
  expect(container.firstElementChild).toBeNull();
  await act(async () => resolve([workspace] as never));
  expect(container.textContent).toContain("Resume");
});

it("explains busy-session restrictions and missing lifecycle capability without duplicating visible state", async () => {
  const activeWorkspace: ManagedWorkspace = {
    ...workspace,
    state: "active",
    directoryState: "present",
  };
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) => (method === "workspaces.list" ? [activeWorkspace] : activeWorkspace) as never,
  );
  setSessions([
    {
      ...newSession("codex", "/project"),
      id: "session",
      worktreeCwd: activeWorkspace.path,
      busy: true,
    },
  ]);
  await act(async () =>
    root.render(createElement(SessionWorkspaceActions, { sessionId: "session", cwd: "/project" })),
  );
  const reviewBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === "Review changes",
  )!;
  const actionsBtn = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Workspace actions"]',
  )!;
  expect(reviewBtn.getAttribute("aria-disabled")).toBe("true");
  expect(reviewBtn.getAttribute("aria-description")).toBe(
    "Wait for this conversation to finish before changing worktrees.",
  );
  expect(actionsBtn.getAttribute("aria-disabled")).toBe("true");
  expect(actionsBtn.getAttribute("aria-description")).toBe(
    "Wait for this conversation to finish before changing worktrees.",
  );

  // Idle session on a Host without workspaces.lifecycle.v1 explains disabled worktree deletion.
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.managed.v1",
    "workspaces.delivery.v1",
  ]);
  await act(async () => {
    setSessions([
      {
        ...newSession("codex", "/project"),
        id: "session",
        worktreeCwd: activeWorkspace.path,
        busy: false,
      },
    ]);
    root.render(
      createElement(SessionWorkspaceActions, { sessionId: "session", cwd: "/project-2" }),
    );
  });
  const idleActions = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Workspace actions"]',
  )!;
  await act(async () => idleActions.click());
  const removeItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (node) => node.textContent?.includes("Delete worktree directory"),
  )!;
  expect(removeItem.getAttribute("aria-disabled")).toBe("true");
  expect(removeItem.getAttribute("aria-description")).toBe(
    "Update bycoda on the computer running the work to inspect storage and safely remove managed directories.",
  );
});
