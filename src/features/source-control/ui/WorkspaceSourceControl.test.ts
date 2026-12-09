// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceSourceControl } from "./WorkspaceSourceControl";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import type { Worktree } from "../model/worktrees";
import { saveWorkspaceProjectNames } from "../../workspace/model/tabGroups";

const { notify, discovery, discover } = vi.hoisted(() => ({
  notify: vi.fn(),
  discover: vi.fn(),
  discovery: {
    modules: {} as Record<string, string[]>,
    error: undefined as string | undefined,
    limits: {} as Record<string, string>,
    refresh: vi.fn(),
  },
}));
vi.mock("../hooks/useGitSubmodules", () => ({
  useGitSubmodules: (...args: unknown[]) => {
    discover(...args);
    return discovery;
  },
}));
vi.mock("../../../platform/tauri/fs", () => ({
  basename: (path: string) => path.split("/").pop(),
  notifyGitChanged: notify,
}));
vi.mock("./GitChangesPanel", () => ({
  GitChangesPanel: (props: {
    cwd: string;
    onOpenFile: (path: string, kind: string) => void;
    onOpenInEditor: (path: string, pin: boolean) => void;
    onOpenAllChanges: (kind: string) => void;
    onOpenCommit: (commit: { sha: string }) => void;
    checkout?: { onRefresh: () => void };
  }) =>
    createElement(
      "section",
      {
        "data-cwd": props.cwd,
        "data-has-checkout": !!props.checkout,
      },
      createElement("button", { onClick: () => props.onOpenFile("same.ts", "staged") }, "diff"),
      createElement("button", { onClick: () => props.onOpenInEditor("same.ts", true) }, "editor"),
      createElement("button", { onClick: () => props.onOpenAllChanges("unstaged") }, "all"),
      createElement("button", { onClick: () => props.onOpenCommit({ sha: "abc" }) }, "commit"),
      props.checkout
        ? createElement("button", { onClick: props.checkout.onRefresh }, "refresh-focused")
        : null,
    ),
}));

let host: HTMLDivElement;
let root: Root;
const opened = vi.fn();

beforeEach(() => {
  resetRetainedState();
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  opened.mockClear();
  notify.mockClear();
  discover.mockClear();
  discovery.modules = {};
  discovery.error = undefined;
  discovery.limits = {};
  discovery.refresh.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = async (paths = ["/wallet/api", "/wallet/mobile"]) =>
  act(async () =>
    root.render(
      createElement(WorkspaceSourceControl, {
        cwd: "/wallet",
        paths,
        enabled: true,
        onOpen: opened,
      }),
    ),
  );

const remount = async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
};

const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const tabPaths = () => tabs().map((node) => node.dataset.tabValue);
const tabFor = (path: string) => tabs().find((node) => node.dataset.tabValue === path)!;
const selectTab = async (path: string) =>
  act(async () => {
    tabFor(path).click();
  });
const activePanel = () => host.querySelector<HTMLElement>("section")!;

it("shows a compact 1-line tab strip above one focused panel in multi-folder workspaces", async () => {
  await render();
  expect(tabPaths()).toEqual(["/wallet/api", "/wallet/mobile"]);
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/wallet/api");
  expect(tabFor("/wallet/api").getAttribute("aria-selected")).toBe("true");

  await selectTab("/wallet/mobile");
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
  expect(tabFor("/wallet/mobile").getAttribute("aria-selected")).toBe("true");

  for (const label of ["diff", "editor", "all", "commit"])
    await act(async () =>
      [...activePanel().querySelectorAll("button")]
        .find((button) => button.textContent === label)!
        .click(),
    );
  expect(opened.mock.calls.map(([request]) => request.cwd)).toEqual(
    Array(4).fill("/wallet/mobile"),
  );
  expect(opened.mock.calls[0][0]).toMatchObject({
    type: "diff",
    path: "same.ts",
    kind: "staged",
  });
  expect(opened.mock.calls[1][0]).toMatchObject({ type: "file", pin: true });
  expect(opened.mock.calls[2][0]).toMatchObject({ type: "diff", kind: "unstaged" });
  expect(opened.mock.calls[3][0]).toMatchObject({ type: "commit", commit: { sha: "abc" } });
});

it("restores workspace repository tab choice after remount and app reload", async () => {
  await render();
  await selectTab("/wallet/mobile");
  await remount();
  await render();
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
  expect(tabFor("/wallet/mobile").getAttribute("aria-selected")).toBe("true");
  await remount();
  resetRetainedState();
  await render();
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
});

it("keeps a selected submodule while discovery is pending and falls back when removed", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  await render();
  await selectTab("/wallet/api/core-pack");
  await remount();
  discovery.modules = {};
  await render();
  expect(activePanel().dataset.cwd).toBe("/wallet/api/core-pack");
  discovery.modules = { "/wallet/api": [] };
  await render();
  expect(activePanel().dataset.cwd).toBe("/wallet/api");
});

it("isolates tab selections when the same panel changes workspace", async () => {
  await render();
  await selectTab("/wallet/mobile");
  await act(async () =>
    root.render(
      createElement(WorkspaceSourceControl, {
        cwd: "/other",
        paths: ["/other/api", "/other/ui"],
        enabled: true,
        onOpen: opened,
      }),
    ),
  );
  expect(activePanel().dataset.cwd).toBe("/other/api");
  await selectTab("/other/ui");
  await render();
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
});

it("uses workspace aliases for repository tabs, preserving same-name paths", async () => {
  const paths = ["/wallet/pf-account/srv", "/wallet/pf-payment/srv"];
  saveWorkspaceProjectNames(paths, {
    [paths[0]]: "pf-account-srv",
    [paths[1]]: "pf-payment-srv",
  });
  await render(paths);
  expect(tabFor(paths[0]).textContent).toContain("pf-account-srv");
  expect(tabFor(paths[1]).textContent).toContain("pf-payment-srv");
  await selectTab(paths[1]);
  expect(activePanel().dataset.cwd).toBe(paths[1]);
});

it("falls back to the first repository when the selected tab leaves the workspace", async () => {
  await render(["/wallet/api", "/wallet/mobile", "/wallet/web"]);
  await selectTab("/wallet/mobile");
  await render(["/wallet/api", "/wallet/web"]);
  expect(activePanel().dataset.cwd).toBe("/wallet/api");
  expect(tabPaths()).toEqual(["/wallet/api", "/wallet/web"]);
});

it("shows a sole repository as the full panel with no tab strip", async () => {
  await render(["/wallet/api"]);
  expect(tabPaths()).toEqual([]);
  expect(activePanel().dataset.cwd).toBe("/wallet/api");
});

it("deduplicates submodules already in a workspace and preserves their own action targets", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  await render(["/wallet/api", "/wallet/api/core-pack"]);
  expect(tabPaths()).toEqual(["/wallet/api", "/wallet/api/core-pack"]);
  await selectTab("/wallet/api/core-pack");
  await act(async () => activePanel().querySelectorAll("button")[1].click());
  expect(opened).toHaveBeenLastCalledWith({
    type: "file",
    cwd: "/wallet/api/core-pack",
    path: "same.ts",
    pin: true,
  });
});

it("retains known repositories on a discovery error and offers retry", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  discovery.error = "offline";
  await render();
  expect(tabPaths()).toEqual(["/wallet/api", "/wallet/api/core-pack", "/wallet/mobile"]);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not refresh repositories",
  );
  const retry = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(discovery.refresh).toHaveBeenCalledOnce();
});

it("lists repositories found before a size limit and says the scan was limited, not failed", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  discovery.limits = { "/wallet/api": "entries" };
  await render();
  expect(tabPaths()).toEqual(["/wallet/api", "/wallet/api/core-pack", "/wallet/mobile"]);
  expect(host.textContent).toContain("(scan limited)");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("recognizes Windows submodule paths already registered with different separators and casing", async () => {
  discovery.modules = { "G:\\repo": ["G:/repo/core-pack"] };
  await render(["G:\\repo", "g:\\repo\\CORE-PACK"]);
  expect(tabPaths()).toHaveLength(2);
});

const tree = (path: string, extra: Partial<Worktree> = {}): Worktree => ({
  path,
  branch: path.split("/").pop()!,
  head: "abcdef1234",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: [],
  ...extra,
});
const trees = {
  "/repo": tree("/repo", { isMain: true, branch: "main" }),
  "/t/mine": tree("/t/mine", { dirty: true, branch: "feat/mine" }),
  "/t/work": tree("/t/work", { dirty: true, branch: "feat/work" }),
  "/t/idle": tree("/t/idle", { branch: "chore/idle" }),
  "/t/agent": tree("/t/agent", { branch: "by/fix-agent" }),
};
const renderCheckouts = (
  cwd = "/t/mine/src",
  worktrees: Record<string, Worktree> = trees,
  focusPath?: string,
) =>
  act(async () =>
    root.render(
      createElement(WorkspaceSourceControl, {
        cwd,
        paths: Object.keys(worktrees),
        worktrees,
        checkouts: true,
        focusPath,
        enabled: true,
        onOpen: opened,
      }),
    ),
  );

it("shows only the active worktree as one panel with no strip when it has no submodules", async () => {
  await renderCheckouts("/t/mine/src", trees, "/t/idle");
  expect(tabPaths()).toEqual([]);
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/t/idle");
  expect(activePanel().dataset.hasCheckout).toBe("true");
  expect(discover).toHaveBeenLastCalledWith(["/t/idle"], true, true);
});

it("never lists other worktrees inside Changes when no submodules exist", async () => {
  await renderCheckouts();
  expect(tabPaths()).toEqual([]);
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/t/mine");
  expect(discover).toHaveBeenLastCalledWith(["/t/mine"], true, true);
});

it("shows a 1-line tab strip only for the active worktree and its submodules, ignoring sibling worktrees", async () => {
  discovery.modules = { "/repo": ["/repo/mobile", "/t/work", "/t/idle"] };
  await renderCheckouts("/t/mine/src", trees, "/repo");
  expect(tabPaths()).toEqual(["/repo", "/repo/mobile"]);
  expect(tabFor("/repo").textContent).toContain("repo");
  expect(tabFor("/repo/mobile").textContent).toContain("mobile");
  expect(activePanel().dataset.cwd).toBe("/repo");
  await selectTab("/repo/mobile");
  expect(activePanel().dataset.cwd).toBe("/repo/mobile");
});

it("targeted panel refresh only notifies the active repository without rescanning discovery", async () => {
  await renderCheckouts();
  const btn = [...activePanel().querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "refresh-focused",
  )!;
  await act(async () => btn.click());
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith("/t/mine", "checkout");
  expect(discovery.refresh).not.toHaveBeenCalled();
});

it("falls back to the session checkout when the focused worktree left the list", async () => {
  await renderCheckouts("/t/mine/src", trees, "/t/gone");
  expect(activePanel().dataset.cwd).toBe("/t/mine");
});

it("falls back to the project folder outside every worktree", async () => {
  await renderCheckouts("/elsewhere", trees);
  expect(activePanel().dataset.cwd).toBe("/repo");
});

it("drops the retired per-session checkout choices once", async () => {
  localStorage.setItem("bycoda.sourceControl.checkout.v1:/repo", "/t/idle");
  await renderCheckouts();
  expect(localStorage.getItem("bycoda.sourceControl.checkout.v1:/repo")).toBeNull();
});
