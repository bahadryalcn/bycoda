// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../platform/tauri/fs", () => ({
  gitBranches: vi.fn(),
  gitCheckout: vi.fn(async () => {}),
  gitCreateBranchFrom: vi.fn(async () => {}),
  gitDeleteRemoteBranch: vi.fn(async () => {}),
  gitMerge: vi.fn(async () => {}),
  gitRebase: vi.fn(async () => {}),
  gitRenameBranch: vi.fn(async () => {}),
  subscribeGitChanged: vi.fn(() => () => {}),
}));
vi.mock("../model/deleteBranch", () => ({ deleteLocalBranch: vi.fn(async () => {}) }));
vi.mock("../model/gitConfirmation", () => ({ confirmGitAction: vi.fn(async () => true) }));

import { GitGraphBranches } from "./GitGraphBranches";
import { gitBranches } from "../../../platform/tauri/fs";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("hides No matching branches when loading fails with permission denied without a cache, then recovers on retry", async () => {
  vi.mocked(gitBranches)
    .mockRejectedValueOnce(new Error("permission denied"))
    .mockResolvedValueOnce({
      current: "main",
      detached: false,
      branches: [
        { name: "main", current: true, remote: null },
        { name: "feature", current: false, remote: null },
      ],
    });

  await act(async () =>
    root.render(
      createElement(GitGraphBranches, {
        cwd: "/repo-graph-branches-perm",
        disabled: false,
        run: vi.fn(async () => true),
      }),
    ),
  );
  await act(async () => {});

  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.textContent).not.toContain("No matching branches");

  const retryBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Try again",
  )!;
  expect(retryBtn).toBeDefined();
  await act(async () => retryBtn.click());
  await act(async () => {});

  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("main");
  expect(container.textContent).toContain("feature");
  expect(container.textContent).not.toContain("No matching branches");
});
