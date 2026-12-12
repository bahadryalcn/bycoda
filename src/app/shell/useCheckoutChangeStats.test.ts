// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../shared/hooks/useRetainedState";
import type { WorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import type { Worktree } from "../../features/source-control/model/worktrees";
import { useCheckoutChangeStats } from "./useCheckoutChangeStats";

const data = vi.hoisted(() => ({
  modules: {} as Record<string, string[]>,
  discovery: vi.fn(),
  single: vi.fn(),
  multiple: vi.fn(),
  trees: [] as Worktree[],
  limits: {} as Record<string, string>,
}));
vi.mock("../../features/source-control/hooks/useGitSubmodules", () => ({
  peekDiscoveredRepositories: () => undefined,
  useGitSubmodules: (...args: unknown[]) => {
    data.discovery(...args);
    return { modules: data.modules, limits: data.limits, refresh: vi.fn() };
  },
}));
vi.mock("../../features/source-control/hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: { worktrees: data.trees } }),
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: (...args: unknown[]) => data.single(...args),
  useProjectsDiffStats: (...args: unknown[]) => data.multiple(...args),
}));
vi.mock("../../features/projects/model/recents", () => ({
  sameProjectPath: (left: string, right: string) => left === right,
}));

const FILES: Record<string, number> = {};
let focus: WorktreeFocus | undefined;
let root: Root;
let host: HTMLDivElement;

function View({ repositories }: { repositories?: string[] }) {
  const result = useCheckoutChangeStats({
    gitRoot: "/repo",
    repositoryPaths: repositories,
    focus,
    active: true,
  });
  return createElement("output", null, JSON.stringify(result));
}

beforeEach(() => {
  resetRetainedState();
  focus = undefined;
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  data.discovery.mockClear();
  data.multiple
    .mockReset()
    .mockImplementation((paths: string[]) =>
      paths.map((path) => ({ files: FILES[path] ?? 1, additions: 2, deletions: 1 })),
    );
  data.modules = { "/repo": ["/repo/mobile"], "/trees/worker": [] };
  data.limits = {};
  data.trees = [
    { path: "/repo", branch: "main", isMain: true, dirty: false, sessionIds: [] },
    { path: "/trees/worker", branch: "feature/worker", isMain: false, dirty: true, sessionIds: [] },
    { path: "/trees/clean", branch: "feature/clean", isMain: false, dirty: false, sessionIds: [] },
    {
      path: "/trees/unknown",
      branch: "feature/unknown",
      isMain: false,
      dirty: null,
      sessionIds: [],
    },
  ] as Worktree[];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reads only the active/session worktree and its gitlinks without summing other worktrees", async () => {
  data.trees = data.trees.map((tree) => (tree.path === "/repo" ? { ...tree, dirty: true } : tree));
  Object.assign(FILES, { "/repo": 7, "/repo/mobile": 2, "/trees/worker": 3 });
  await act(async () => root.render(createElement(View)));
  expect(data.multiple).toHaveBeenLastCalledWith(["/repo", "/repo/mobile"], true, "/repo");
  const result = JSON.parse(host.textContent!);
  expect(result.changeStats).toEqual({ files: 9, additions: 4, deletions: 2 });
  expect(result.changeScope.title).toBe("main");
  delete FILES["/repo"];
  delete FILES["/repo/mobile"];
  delete FILES["/trees/worker"];
});

it("counts explicit workspace repositories once and ignores cached worktree focus", async () => {
  await act(async () =>
    root.render(createElement(View, { repositories: ["/repo", "/repo/mobile", "/api"] })),
  );
  expect(data.multiple).toHaveBeenLastCalledWith(
    ["/repo", "/repo/mobile", "/api"],
    true,
    undefined,
  );
  const result = JSON.parse(host.textContent!);
  expect(result.changeStats.files).toBe(3);
  expect(result.changeScope).toBeNull();
});

it("does not cap the total: four digits stay exact", async () => {
  data.modules = { "/repo": [] };
  FILES["/repo"] = 1234;
  await act(async () => root.render(createElement(View)));
  expect(JSON.parse(host.textContent!).changeStats.files).toBe(1234);
  delete FILES["/repo"];
});

it("never reads other clean, worker or unknown worktrees when unfocused", async () => {
  await act(async () => root.render(createElement(View)));
  for (const call of data.multiple.mock.calls) {
    expect(call[0]).not.toContain("/trees/worker");
    expect(call[0]).not.toContain("/trees/clean");
    expect(call[0]).not.toContain("/trees/unknown");
  }
});

it("follows a focused worktree, including the project folder, with gitlinks-only discovery", async () => {
  focus = { path: "/trees/clean", branch: "feature/clean" };
  await act(async () => root.render(createElement(View)));
  expect(data.discovery).toHaveBeenLastCalledWith(["/trees/clean"], true, false);
  expect(data.multiple).toHaveBeenLastCalledWith(["/trees/clean"], true, "/trees/clean");
  expect(JSON.parse(host.textContent!).changeScopeLabel).toContain("clean");

  focus = { path: "/repo", branch: "main" };
  await act(async () => root.render(createElement(View)));
  expect(data.discovery).toHaveBeenLastCalledWith(["/repo"], true, false);
  expect(data.multiple).toHaveBeenLastCalledWith(["/repo", "/repo/mobile"], true, "/repo");
});

it("falls back to the primary worktree when the focused worktree is no longer listed", async () => {
  focus = { path: "/trees/gone", branch: "gone" };
  await act(async () => root.render(createElement(View)));
  expect(JSON.parse(host.textContent!).changeScope.title).toBe("main");
  expect(data.multiple).toHaveBeenLastCalledWith(["/repo", "/repo/mobile"], true, "/repo");
});

it("keeps totals unknown until the active worktree has a reading", async () => {
  data.multiple.mockReturnValue([null]);
  await act(async () => root.render(createElement(View)));
  expect(JSON.parse(host.textContent!).changeStats).toBeNull();
});

it("uses the project root alone when only one worktree exists", async () => {
  data.trees = [data.trees[0]!];
  await act(async () => root.render(createElement(View)));
  expect(data.multiple).toHaveBeenLastCalledWith(["/repo", "/repo/mobile"], true, "/repo");
  expect(JSON.parse(host.textContent!).changeScope).toBeNull();
});
