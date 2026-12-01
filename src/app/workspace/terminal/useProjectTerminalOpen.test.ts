// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ProjectTerminalDock } from "../../../features/projects/model/projectTerminal";
import * as groupLock from "../../../features/group-lock/model/groupLock";
import { useProjectTerminalOpen, type ProjectTerminalOpenDeps } from "./useProjectTerminalOpen";

const toasts = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("../../../shared/ui/ToastRegion", async (original) => ({
  ...(await original<typeof import("../../../shared/ui/ToastRegion")>()),
  toast: toasts,
}));
vi.mock("../../../features/connections/public/connections", async (original) => ({
  ...(await original<typeof import("../../../features/connections/public/connections")>()),
  useRemoteMachines: () => ({
    machines: [
      { id: "other-ssh", environmentId: "other", ssh: {} },
      { id: "url-connection", environmentId: "url-only" },
      { id: "saved-ssh", environmentId: "owner", ssh: {} },
    ],
  }),
}));

it("runs a local conversation's code in its project dock, whatever the folder's spelling", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let docks: ProjectTerminalDock[] = [];
  let actions!: ReturnType<typeof useProjectTerminalOpen>;
  const projectCwd = "C:/work/shop";
  function Consumer() {
    actions = useProjectTerminalOpen({
      projectCwd,
      projectCwdRef: { current: projectCwd },
      terminalCwd: projectCwd,
      setComposerFocused: () => {},
      sessionsRef: {
        current: [
          { id: "here", cwd: String.raw`C:\work\shop` },
          { id: "elsewhere", cwd: "C:/work/other" },
        ],
      },
      dock: {
        setProjectTerminals: (
          update: (previous: ProjectTerminalDock[]) => ProjectTerminalDock[],
        ) => {
          docks = update(docks);
        },
        setProjectTerminalFocused: () => {},
        lastDockSideRef: { current: "bottom" },
        projectTerminalsRef: { current: docks },
      },
    } as unknown as ProjectTerminalOpenDeps);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Consumer)));
    expect(actions.onRunSessionCode("elsewhere", "C:/work/other", "pwsh", "run-0")).toBe(false);
    expect(docks).toEqual([]);
    expect(actions.onRunSessionCode("here", "C:/work/shop/tree", "pwsh", "run-1")).toBe(true);
    expect(docks[0].pane.files).toEqual([
      expect.objectContaining({ id: "run-1", cwd: "C:/work/shop/tree", shellProfile: "pwsh" }),
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens remote shells over saved SSH, or on the project's Host without SSH", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const projectCwdRef = { current: "remote://owner/G:/project" };
  const terminalCwd = "remote://owner/G:/worktree with spaces";
  let docks: ProjectTerminalDock[] = [];
  let actions!: ReturnType<typeof useProjectTerminalOpen>;
  function Consumer() {
    actions = useProjectTerminalOpen({
      projectCwd: projectCwdRef.current,
      projectCwdRef,
      terminalCwd,
      setComposerFocused: () => {},
      dock: {
        setProjectTerminals: (
          update: (previous: ProjectTerminalDock[]) => ProjectTerminalDock[],
        ) => {
          docks = update(docks);
        },
        setProjectTerminalFocused: () => {},
        lastDockSideRef: { current: "bottom" },
        projectTerminalsRef: { current: docks },
      },
    } as unknown as ProjectTerminalOpenDeps);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Consumer)));
    expect(actions.remoteTerminalAvailable).toBe(true);
    expect(actions.openProjectTerminal("remote://other/G:/project")).toBe(false);
    expect(docks).toEqual([]);
    actions.onNewTerminal();
    const first = docks[0].pane.activeFileId;
    expect(docks[0].sshShells?.[first]).toEqual({
      connectionId: "saved-ssh",
      project: { environmentId: "owner", cwd: "G:/worktree with spaces" },
    });
    actions.onSplitProjectTerminal(first);
    const second = docks[0].pane.activeFileId;
    expect(docks[0].sshShells?.[second]).toEqual(docks[0].sshShells?.[first]);
    expect(docks[0].splitGroups).toEqual([[first, second]]);
    expect(docks[0].hostShells).toBeUndefined();
    projectCwdRef.current = "remote://url-only/G:/project";
    await act(async () => root.render(createElement(Consumer)));
    expect(actions.remoteTerminalAvailable).toBe(true);
    expect(actions.openProjectTerminal("remote://owner/G:/project")).toBe(false);
    expect(actions.openProjectTerminal(projectCwdRef.current, "pwsh")).toBe(false);
    expect(docks).toHaveLength(1);
    expect(actions.openProjectTerminal(projectCwdRef.current)).toBe(true);
    const hostDock = docks[1];
    const hosted = hostDock.pane.activeFileId;
    expect(hostDock.sshShells).toBeUndefined();
    expect(hostDock.hostShells?.[hosted]).toEqual({ projectCwd: "remote://url-only/G:/project" });
    actions.onSplitProjectTerminal(hosted);
    const hostedSplit = docks[1].pane.activeFileId;
    expect(docks[1].hostShells?.[hostedSplit]).toEqual(docks[1].hostShells?.[hosted]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens a chat's terminal only in the dock, and never replaces the chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toasts.show.mockClear();
  const root = createRoot(document.createElement("div"));
  let docks: ProjectTerminalDock[] = [];
  let actions!: ReturnType<typeof useProjectTerminalOpen>;
  const setSessions = vi.fn();
  const setTabs = vi.fn();
  const projectCwd = "C:/work/shop";
  function Consumer() {
    actions = useProjectTerminalOpen({
      activeTab: { id: "tab", focusedId: "scratch" },
      projectCwd,
      projectCwdRef: { current: projectCwd },
      terminalCwd: projectCwd,
      setComposerFocused: () => {},
      setSessions,
      setTabs,
      followProject: () => {},
      sessionsRef: {
        current: [
          { id: "here", cwd: projectCwd, worktreeCwd: "C:/trees/shop-1", blocks: [] },
          {
            id: "scratch",
            cwd: "~",
            scratchWorkspace: true,
            remoteExecutionEnvironmentId: "other",
            blocks: [],
          },
          { id: "remote", cwd: "remote://other/work/shop", blocks: [] },
        ],
      },
      dock: {
        setProjectTerminals: (
          update: (previous: ProjectTerminalDock[]) => ProjectTerminalDock[],
        ) => {
          docks = update(docks);
        },
        setProjectTerminalFocused: () => {},
        lastDockSideRef: { current: "bottom" },
        projectTerminalsRef: { current: docks },
      },
    } as unknown as ProjectTerminalOpenDeps);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Consumer)));
    act(() => actions.onNewTerminalInSession("scratch"));
    expect(docks).toEqual([]);
    expect(toasts.show).toHaveBeenCalledOnce();
    act(() => actions.onNewTerminalInSession("here"));
    expect(docks[0].pane.files).toEqual([expect.objectContaining({ cwd: "C:/trees/shop-1" })]);
    // Another computer's folder opens in its own dock, in a shell on that computer.
    act(() => actions.onNewTerminalInSession("remote"));
    expect(docks[1].projectPath).toBe("remote://other/work/shop");
    expect(docks[1].sshShells?.[docks[1].pane.activeFileId]?.project).toEqual({
      environmentId: "other",
      cwd: "/work/shop",
    });
    expect(setSessions).not.toHaveBeenCalled();
    expect(setTabs).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens a chat's terminal in its own project's dock and shows it, in a split of several projects", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toasts.show.mockClear();
  const root = createRoot(document.createElement("div"));
  const shop = "C:/work/shop";
  const projectCwdRef = { current: shop };
  const followProject = vi.fn();
  const setTabs = vi.fn();
  let docks: ProjectTerminalDock[] = [];
  let actions!: ReturnType<typeof useProjectTerminalOpen>;
  function Consumer() {
    actions = useProjectTerminalOpen({
      projectCwd: projectCwdRef.current,
      projectCwdRef,
      terminalCwd: shop,
      setComposerFocused: () => {},
      setTabs,
      followProject,
      sessionsRef: {
        current: [
          { id: "shop", cwd: shop, blocks: [] },
          { id: "blog", cwd: "C:/work/blog", worktreeCwd: "C:/trees/blog-1", blocks: [] },
          { id: "ssh", cwd: "remote://owner/work/shop", blocks: [] },
          { id: "host", cwd: "remote://url-only/work/shop", blocks: [] },
        ],
      },
      dock: {
        setProjectTerminals: (
          update: (previous: ProjectTerminalDock[]) => ProjectTerminalDock[],
        ) => {
          docks = update(docks);
        },
        setProjectTerminalFocused: () => {},
        lastDockSideRef: { current: "bottom" },
        projectTerminalsRef: { current: docks },
      },
    } as unknown as ProjectTerminalOpenDeps);
    return null;
  }
  const open = (id: string) => {
    act(() => actions.onNewTerminalInSession(id));
    return docks.at(-1)!;
  };
  try {
    await act(async () => root.render(createElement(Consumer)));
    const blog = open("blog");
    expect(blog.projectPath).toBe("C:/work/blog");
    expect(blog.pane.files).toEqual([expect.objectContaining({ cwd: "C:/trees/blog-1" })]);
    expect(followProject).toHaveBeenLastCalledWith("C:/work/blog");

    // A remote folder never opens a shell here, whatever project is on screen.
    const ssh = open("ssh");
    expect(ssh.projectPath).toBe("remote://owner/work/shop");
    expect(ssh.sshShells?.[ssh.pane.activeFileId]).toMatchObject({ connectionId: "saved-ssh" });
    const host = open("host");
    expect(host.hostShells?.[host.pane.activeFileId]).toEqual({
      projectCwd: "remote://url-only/work/shop",
    });

    // The local chat keeps its own dock while a remote project is on screen.
    projectCwdRef.current = "remote://owner/work/shop";
    await act(async () => root.render(createElement(Consumer)));
    expect(open("shop").projectPath).toBe(shop);
    expect(followProject).toHaveBeenLastCalledWith(shop);

    const locked = vi.spyOn(groupLock, "isProjectLocked").mockReturnValue(true);
    followProject.mockClear();
    act(() => actions.onNewTerminalInSession("blog"));
    locked.mockRestore();
    expect(docks).toHaveLength(4);
    expect(docks[0].pane.files).toHaveLength(1);
    expect(followProject).not.toHaveBeenCalled();
    expect(setTabs).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
