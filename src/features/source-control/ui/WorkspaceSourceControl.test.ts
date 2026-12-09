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
vi.mock("../../../shared/ui/SearchableSelect", () => ({
  SearchableSelect: (props: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  }) =>
    createElement(
      "select",
      {
        "aria-label": props.label,
        value: props.value,
        onChange: (event: { target: { value: string } }) => props.onChange(event.target.value),
      },
      props.options.map((option) =>
        createElement("option", { key: option.value, value: option.value }, option.label),
      ),
    ),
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

vi.mock("./GitPanelSections", () => ({
  GitPanelSections: (props: { cwd: string }) =>
    createElement("div", { "data-sections-cwd": props.cwd }),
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

const choose = async (path: string) =>
  act(async () => {
    const select = host.querySelector("select")!;
    select.value = path;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

const remount = async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
};

const stripPaths = () =>
  [...host.querySelectorAll<HTMLElement>("[data-git-repository]")].map(
    (node) => node.dataset.gitRepository,
  );
const stripRow = (path: string) =>
  host.querySelector<HTMLElement>(`[data-git-repository="${path}"]`)!;
const selectRow = async (path: string) =>
  act(async () => {
    stripRow(path).querySelector<HTMLButtonElement>("button")!.click();
  });
const activePanel = () => host.querySelector<HTMLElement>("section")!;
const clickFilter = async (label: string) =>
  act(async () => {
    const button = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (node) => node.textContent?.trim() === label,
    )!;
    button.click();
  });

it("uses Master-Detail in multi-folder workspaces: compact strip above one focused panel", async () => {
  await render();
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/mobile"]);
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/wallet/api");
  expect(stripRow("/wallet/api").querySelector("button")?.getAttribute("aria-current")).toBe(
    "true",
  );

  await selectRow("/wallet/mobile");
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
  expect(stripRow("/wallet/mobile").querySelector("button")?.getAttribute("aria-current")).toBe(
    "true",
  );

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

it("restores repository choice immediately after session navigation and app reload", async () => {
  await render();
  await choose("/wallet/mobile");
  await remount();
  await render();
  expect(host.querySelector("select")!.value).toBe("/wallet/mobile");
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
  expect(stripPaths()).toEqual([]);
  await remount();
  resetRetainedState();
  await render();
  expect(host.querySelector("select")!.value).toBe("/wallet/mobile");
  await choose("");
  await remount();
  resetRetainedState();
  await render();
  expect(host.querySelector("select")!.value).toBe("");
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/mobile"]);
});

it("keeps a selected submodule while discovery is pending and uses confirmed removal as fallback", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  await render();
  await choose("/wallet/api/core-pack");
  await remount();
  discovery.modules = {};
  await render();
  expect(host.querySelector("select")!.value).toBe("/wallet/api/core-pack");
  expect(activePanel().dataset.cwd).toBe("/wallet/api/core-pack");
  discovery.modules = { "/wallet/api": [] };
  await render();
  expect(host.querySelector("select")!.value).toBe("");
});

it("retains strip selection and isolates choices when the same panel changes workspace", async () => {
  await render();
  await selectRow("/wallet/mobile");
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
  await choose("/other/ui");
  await render();
  expect(activePanel().dataset.cwd).toBe("/wallet/mobile");
});

it("uses workspace aliases for repository rows and selection, preserving same-name paths", async () => {
  const paths = ["/wallet/pf-account/srv", "/wallet/pf-payment/srv"];
  saveWorkspaceProjectNames(paths, {
    [paths[0]]: "pf-account-srv",
    [paths[1]]: "pf-payment-srv",
  });
  await render(paths);
  expect([...host.querySelectorAll("option")].map((option) => option.textContent)).toContain(
    "pf-account-srv",
  );
  expect(stripRow(paths[1]).textContent).toContain("pf-payment-srv");
  await choose(paths[0]);
  expect(activePanel().dataset.cwd).toBe(paths[0]);
});

it("supports single-repo review, root-repo review and targeted refresh", async () => {
  await render();
  await choose("/wallet/mobile");
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(stripPaths()).toEqual([]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Refresh source control"]')!.click(),
  );
  expect(notify).toHaveBeenCalledWith("/wallet/mobile", "checkout");
  expect(notify).toHaveBeenCalledTimes(1);
  await choose("/wallet");
  expect(activePanel().dataset.cwd).toBe("/wallet");
  await choose("");
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/mobile"]);
});

it("falls back to all rows when the selected repository leaves the workspace", async () => {
  await render(["/wallet/api", "/wallet/mobile", "/wallet/web"]);
  await choose("/wallet/mobile");
  await render(["/wallet/api", "/wallet/web"]);
  expect(host.querySelector("select")!.value).toBe("");
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/web"]);
});

it("shows a sole repository as the full panel named in the selector, without a strip", async () => {
  await render(["/wallet/api"]);
  expect(host.querySelector("select")!.value).toBe("/wallet/api");
  expect(stripPaths()).toEqual([]);
  expect(activePanel().dataset.cwd).toBe("/wallet/api");
});

it("deduplicates submodules already in a workspace and preserves their own action targets", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  await render(["/wallet/api", "/wallet/api/core-pack"]);
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/api/core-pack"]);
  await choose("/wallet/api/core-pack");
  await act(async () => activePanel().querySelectorAll("button")[1].click());
  expect(opened).toHaveBeenLastCalledWith({
    type: "file",
    cwd: "/wallet/api/core-pack",
    path: "same.ts",
    pin: true,
  });
});

it("retains known repositories on a discovery error and offers refresh", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  discovery.error = "offline";
  await render();
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/api/core-pack", "/wallet/mobile"]);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not refresh repositories",
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Refresh source control"]')!.click(),
  );
  expect(discovery.refresh).toHaveBeenCalledOnce();
});

it("lists repositories found before a size limit and says the scan was limited, not failed", async () => {
  discovery.modules = { "/wallet/api": ["/wallet/api/core-pack"] };
  discovery.limits = { "/wallet/api": "entries" };
  await render();
  expect(stripPaths()).toEqual(["/wallet/api", "/wallet/api/core-pack", "/wallet/mobile"]);
  expect(host.textContent).toContain("(scan limited)");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("recognizes Windows submodule paths already registered with different separators and casing", async () => {
  discovery.modules = { "G:\\repo": ["G:/repo/core-pack"] };
  await render(["G:\\repo", "g:\\repo\\CORE-PACK"]);
  expect(stripPaths()).toHaveLength(2);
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
const cleanTrees = Object.fromEntries(
  Object.entries(trees).map(([path, item]) => [path, { ...item, dirty: false }]),
);

it("has no tabs and no worktree dropdown in the overview", async () => {
  await renderCheckouts();
  expect(host.querySelector("select")).toBeNull();
  expect(host.querySelector('[role="tab"]')).toBeNull();
});

it("defaults to Active worktrees, mounts only one GitChangesPanel, and switches filters cleanly", async () => {
  await renderCheckouts();
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/t/mine");
  // Default Active filter shows only dirty/unpushed worktrees.
  expect(stripPaths()).toEqual(["/t/mine", "/t/work"]);

  // Switching to All reveals clean and agent worktrees without mounting extra GitChangesPanels.
  await clickFilter("All");
  expect(stripPaths()).toEqual(["/t/mine", "/t/work", "/repo", "/t/idle", "/t/agent"]);
  expect(host.querySelectorAll("section")).toHaveLength(1);

  // Selecting an idle worktree focuses it in the single panel below.
  await selectRow("/t/idle");
  expect(activePanel().dataset.cwd).toBe("/t/idle");

  // Switching to Agents shows only agent-managed worktrees.
  await clickFilter("Agents");
  expect(stripPaths()).toEqual(["/t/agent"]);
  expect(activePanel().dataset.cwd).toBe("/t/agent");
});

it("runs child-repository discovery only for the single active worktree", async () => {
  await renderCheckouts();
  expect(discover).toHaveBeenLastCalledWith(["/t/mine"], true, true);
  await selectRow("/t/work");
  expect(discover).toHaveBeenLastCalledWith(["/t/work"], true, true);
});

it("avoids repeating the project folder name on secondary worktrees", async () => {
  const mobileTrees = {
    "/dev/mobile": tree("/dev/mobile", { isMain: true, branch: "main" }),
    "/trees/a/mobile": tree("/trees/a/mobile", {
      dirty: true,
      branch: "feat/mobile-icons-rpc",
    }),
    "/trees/b/mobile": tree("/trees/b/mobile", {
      unpushed: 1,
      branch: "by/fix-session-load-flapping",
    }),
  };
  await renderCheckouts("/dev/mobile", mobileTrees);
  await clickFilter("All");
  expect(stripRow("/dev/mobile").textContent).toContain("mobile");
  expect(stripRow("/dev/mobile").textContent).toContain("main");
  expect(stripRow("/trees/a/mobile").textContent).toContain("feat/mobile-icons-rpc");
  expect(stripRow("/trees/a/mobile").textContent).not.toContain("mobilemobile");
  expect(stripRow("/trees/b/mobile").textContent).toContain("by/fix-session-load-flapping");
  expect(stripRow("/trees/b/mobile").textContent).not.toContain("mobile");
});

it("focuses the session worktree when no worktree has uncommitted changes", async () => {
  await renderCheckouts("/t/mine/src", cleanTrees);
  expect(stripPaths()).toEqual(["/t/mine", "/repo", "/t/work", "/t/idle", "/t/agent"]);
  expect(activePanel().dataset.cwd).toBe("/t/mine");
});

it("never counts an unknown state as active changes", async () => {
  const unknown = Object.fromEntries(
    Object.entries(trees).map(([path, item]) => [path, { ...item, dirty: null }]),
  );
  await renderCheckouts("/t/mine/src", unknown);
  expect(stripPaths()).toEqual(["/t/mine", "/repo", "/t/work", "/t/idle", "/t/agent"]);
});

it("shows only the focused worktree as one panel with no strip when it has no submodules", async () => {
  await renderCheckouts("/t/mine/src", trees, "/t/idle");
  expect(stripPaths()).toEqual([]);
  expect(host.querySelectorAll("section")).toHaveLength(1);
  expect(activePanel().dataset.cwd).toBe("/t/idle");
  expect(activePanel().dataset.hasCheckout).toBe("true");
  expect(host.querySelector("[data-checkout-overview]")).toBeNull();
  expect(discover).toHaveBeenLastCalledWith(["/t/idle"], true, true);
});

it("shows a focused worktree and its nested submodule in the strip and ignores sibling worktrees", async () => {
  discovery.modules = { "/repo": ["/repo/mobile", "/t/work", "/t/idle"] };
  await renderCheckouts("/t/mine/src", trees, "/repo");
  expect(stripPaths()).toEqual(["/repo", "/repo/mobile"]);
  expect(stripRow("/repo/mobile").dataset.nested).toBe("true");
  expect(stripRow("/repo").dataset.nested).toBeUndefined();
  expect(host.textContent).not.toContain("Separate repository");
  await selectRow("/repo/mobile");
  expect(activePanel().dataset.cwd).toBe("/repo/mobile");
});

it("targeted panel refresh only notifies the active repository without rescanning discovery", async () => {
  await renderCheckouts();
  const btn = [...activePanel().querySelectorAll("button")].find(
    (b) => b.textContent === "refresh-focused",
  )!;
  await act(async () => btn.click());
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith("/t/mine", "checkout");
  expect(discovery.refresh).not.toHaveBeenCalled();
});

it("falls back to the overview when the focused worktree left the list", async () => {
  await renderCheckouts("/t/mine/src", trees, "/t/gone");
  expect(host.querySelector("[data-checkout-overview]")).not.toBeNull();
  expect(activePanel().dataset.cwd).toBe("/t/mine");
});

it("falls back to the project folder outside every worktree", async () => {
  await renderCheckouts("/elsewhere", cleanTrees);
  expect(activePanel().dataset.cwd).toBe("/repo");
});

it("drops the retired per-session checkout choices once", async () => {
  localStorage.setItem("bycoda.sourceControl.checkout.v1:/t/mine", "/t/idle");
  await renderCheckouts();
  expect(localStorage.getItem("bycoda.sourceControl.checkout.v1:/t/mine")).toBeNull();
  expect(activePanel().dataset.cwd).toBe("/t/mine");
});
