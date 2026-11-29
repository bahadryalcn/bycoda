// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SourceControl } from "./SourceControl";
import type { Worktrees, Worktree } from "../model/worktrees";
import { setWorktreeFocus } from "../model/worktreeFocus";

const state = vi.hoisted(() => ({
  snapshot: {} as { data?: Worktrees; error?: string; loading?: boolean },
  refresh: vi.fn(),
  notify: vi.fn(),
  modules: {} as Record<string, string[]>,
}));
vi.mock("../hooks/useGitSubmodules", () => ({
  useGitSubmodules: () => ({ modules: state.modules, limits: {}, refresh: vi.fn() }),
}));
vi.mock("../hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ ...state.snapshot, refresh: state.refresh }),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  basename: (path: string) => path.split("/").pop(),
  notifyGitChanged: state.notify,
  subscribeGitChanged: () => () => {},
  isGitWatched: () => false,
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
    selectedPath?: string;
    repository?: {
      name: string;
      expanded?: boolean;
      onToggle: (expanded: boolean) => void;
    };
    onOpenFile: (file: string, kind: string) => void;
    onOpenCommit: (commit: { sha: string }) => void;
    checkout?: { onRefresh: () => void };
  }) =>
    createElement(
      "section",
      { "data-cwd": props.cwd, "data-selected": props.selectedPath },
      createElement(
        "button",
        {
          "aria-expanded": props.repository?.expanded,
          onClick: () => props.repository?.onToggle(!props.repository.expanded),
        },
        props.repository?.name ?? "Changes",
      ),
      createElement("button", { onClick: () => props.onOpenFile("same.ts", "unstaged") }, "diff"),
      createElement("button", { onClick: () => props.onOpenCommit({ sha: "abc" }) }, "commit"),
      props.checkout
        ? createElement("button", {
            "aria-label": "Refresh source control",
            onClick: props.checkout.onRefresh,
          })
        : null,
    ),
}));
let container: HTMLDivElement;
let root: Root;
const opened = vi.fn();
const directOpen = vi.fn();
const tree = (path: string, branch: string, isMain = false): Worktree => ({
  path,
  branch,
  isMain,
  head: "abc",
  locked: false,
  prunable: false,
  missing: false,
  dirty: true,
  unpushed: 0,
  sessionIds: [],
});
beforeEach(() => {
  localStorage.clear();
  setWorktreeFocus("/repo", undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.snapshot = {};
  state.modules = {};
  state.refresh.mockReset();
  state.notify.mockReset();
  opened.mockReset();
  directOpen.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const render = (
  cwd = "/repo",
  repositoryPaths?: string[],
  selection?: { sessionCwd: string; selectedPath?: string },
) =>
  act(async () =>
    root.render(
      createElement(SourceControl, {
        cwd,
        repositoryPaths,
        ...selection,
        enabled: true,
        onOpenRepository: opened,
        onOpenFile: directOpen,
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
it("opens the session checkout, lists others in the overview, and scopes diffs and commits", async () => {
  state.snapshot = {
    data: {
      defaultRoot: "/trees",
      worktrees: [
        tree("/repo", "main", true),
        tree("/trees/task", "mc/task"),
        { ...tree("/trees/deleted", "mc/deleted"), missing: true },
      ],
    },
  };
  await render("/trees/task/src");
  // All worktrees: the session worktree and the project folder open, no selector or tabs.
  expect([...container.querySelectorAll("section")].map((row) => row.dataset.cwd)).toEqual([
    "/trees/task",
    "/repo",
  ]);
  expect(container.querySelector('select[aria-label="Worktree"]')).toBeNull();
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(container.textContent).not.toContain("mc/deleted");
  // The header focus shows one worktree and scopes diffs and commits to it.
  await act(async () => setWorktreeFocus("/repo", { path: "/trees/task", branch: "mc/task" }));
  expect(container.querySelectorAll("section")).toHaveLength(1);
  expect(container.querySelector("section")?.dataset.cwd).toBe("/trees/task");
  const buttons = container.querySelector("section")!.querySelectorAll("button");
  await act(async () => buttons[1].click());
  expect(opened).toHaveBeenLastCalledWith({
    type: "diff",
    cwd: "/trees/task",
    path: "same.ts",
    kind: "unstaged",
    pin: undefined,
  });
  await act(async () => buttons[2].click());
  expect(opened).toHaveBeenLastCalledWith({
    type: "commit",
    cwd: "/trees/task",
    commit: { sha: "abc" },
    pin: undefined,
  });
  expect(directOpen).not.toHaveBeenCalled();
  // The project folder is a focus too, not the overview.
  await act(async () => setWorktreeFocus("/repo", { path: "/repo", branch: "main" }));
  expect(container.querySelectorAll("section")).toHaveLength(1);
  expect(container.querySelector("section")?.dataset.cwd).toBe("/repo");
});
it("keeps the overview anchored to the session while a file from another worktree is open", async () => {
  state.snapshot = {
    data: {
      defaultRoot: "/trees",
      worktrees: [tree("/repo", "main", true), tree("/trees/task", "mc/task")],
    },
  };
  await render("/repo", undefined, { sessionCwd: "/repo" });
  const rows = () =>
    [...container.querySelectorAll("section")].map((row) => [
      row.dataset.cwd,
      row.dataset.selected,
    ]);
  expect(rows()).toEqual([
    ["/repo", undefined],
    ["/trees/task", undefined],
  ]);
  const first = container.querySelector("section");
  // Opening a file from the task worktree retargets the Changes cwd to it.
  await render("/trees/task", undefined, { sessionCwd: "/repo", selectedPath: "a.ts" });
  // The order stays, the panel is not remounted, and the selection marks the file's worktree.
  expect(rows()).toEqual([
    ["/repo", undefined],
    ["/trees/task", "a.ts"],
  ]);
  expect(container.querySelector("section")).toBe(first);
});
it("focuses a remote worktree without changing machine identity and returns to all worktrees", async () => {
  const main = "remote://mac/Users/me/repo";
  const task = "remote://mac/Users/me/trees/task";
  state.snapshot = {
    data: {
      defaultRoot: "remote://mac/Users/me/trees",
      worktrees: [tree(main, "main", true), tree(task, "mc/task")],
    },
  };
  await render(main);
  // Both worktrees have uncommitted changes, so both are same-level sections.
  expect(container.querySelectorAll("[data-checkout-overview] section")).toHaveLength(2);
  await act(async () => setWorktreeFocus(main, { path: task, branch: "mc/task" }));
  expect(container.querySelectorAll("section")).toHaveLength(1);
  expect(container.querySelector("section")?.dataset.cwd).toBe(task);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Refresh source control"]')!.click(),
  );
  expect(state.refresh).toHaveBeenCalledOnce();
  expect(state.notify).toHaveBeenCalledWith(task, "checkout");
  await act(async () => setWorktreeFocus(main, undefined));
  expect(container.querySelector("[data-checkout-overview]")).not.toBeNull();
});
it("shows no worktree discovery failure for a folder that is not a repository", async () => {
  state.snapshot = {
    error: "fatal: not a git repository (or any of the parent directories): .git",
  };
  await render();
  expect(container.querySelector("section")?.dataset.cwd).toBe("/repo");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("Retry");
});
it("preserves the ordinary panel when discovery fails and keeps a usable list on refresh failure", async () => {
  state.snapshot = { error: "Unavailable" };
  await render();
  expect(container.querySelector("select")).toBeNull();
  expect(container.querySelector("section")?.dataset.cwd).toBe("/repo");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn’t load worktrees",
  );
  const initialPanel = container.querySelector("section");
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(state.refresh).toHaveBeenCalledOnce();
  state.snapshot = { error: "Unavailable", loading: true };
  await render();
  expect(container.querySelector("section")).toBe(initialPanel);
  expect(container.querySelector("section")?.dataset.cwd).toBe("/repo");
  state.snapshot = {
    error: "Unavailable",
    data: {
      defaultRoot: "/trees",
      worktrees: [tree("/repo", "main", true), tree("/trees/task", "mc/task")],
    },
  };
  await render();
  expect(container.querySelectorAll("section")).toHaveLength(2);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not refresh worktrees",
  );
});

it("shows the parent and nested submodules separately and opens each diff in its own repository", async () => {
  state.modules = { "/repo": ["/repo/core-pack", "/repo/core-pack/nested"] };
  await render();
  expect([...container.querySelectorAll("section")].map((row) => row.dataset.cwd)).toEqual([
    "/repo",
    "/repo/core-pack",
    "/repo/core-pack/nested",
  ]);
  const module = container.querySelector('[data-cwd="/repo/core-pack"]')!;
  expect(module.textContent).toContain("core-pack");
  await act(async () => module.querySelectorAll("button")[1].click());
  expect(opened).toHaveBeenLastCalledWith({
    type: "diff",
    cwd: "/repo/core-pack",
    path: "same.ts",
    kind: "unstaged",
    pin: undefined,
  });
  await act(async () => {
    const select = container.querySelector("select")!;
    select.value = "/repo/core-pack/nested";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.querySelectorAll("section")).toHaveLength(1);
  expect(container.querySelector("section")?.dataset.cwd).toBe("/repo/core-pack/nested");
});
