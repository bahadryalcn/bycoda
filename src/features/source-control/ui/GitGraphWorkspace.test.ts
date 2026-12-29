// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../platform/tauri/fs", () => ({
  gitBranches: vi.fn(async () => ({ current: "feature", detached: false, branches: [] })),
  gitConflicts: vi.fn(async () => []),
  gitDiffIndex: vi.fn(),
  gitFetch: vi.fn(async () => {}),
  gitOperationState: vi.fn(async () => null),
  gitPull: vi.fn(async () => {}),
  gitPush: vi.fn(),
  gitStash: vi.fn(async () => {}),
  gitStageAll: vi.fn(async () => {}),
  gitUnstageAll: vi.fn(async () => {}),
  notifyGitChanged: vi.fn(),
  subscribeGitChanged: vi.fn(() => () => {}),
}));
vi.mock("./GitGraphBranches", () => ({ GitGraphBranches: () => null }));
vi.mock("./GitStashSection", () => ({ GitStashSection: () => null }));
vi.mock("./GitChangesPanel", () => ({ GitChangesPanel: () => null }));
vi.mock("./GitGraphCommitInspector", () => ({ GitGraphCommitInspector: () => null }));
vi.mock("./GitGraphConflictEditor", () => ({ GitGraphConflictEditor: () => null }));
vi.mock("./WorkingTreeDiff", () => ({ WorkingTreeDiff: () => null }));
vi.mock("../../files/public/fileWatch", () => ({ invalidateWatchedFiles: vi.fn() }));
vi.mock("../model/gitIndexStore", () => ({ invalidateGitIndex: vi.fn() }));

import { GitGraphWorkspace } from "./GitGraphWorkspace";
import {
  gitDiffIndex,
  gitPush,
  type GitDiffIndex,
  type GitHistoryCommit,
} from "../../../platform/tauri/fs";
import { setGitFeedback } from "../model/gitPanelState";

const makeIndex = (overrides: Partial<GitDiffIndex> = {}): GitDiffIndex => ({
  repository: true,
  branch: "feature",
  head: "1111111111111111111111111111111111111111",
  upstream: "origin/feature",
  remote: "origin",
  defaultBranch: "main",
  aheadOfDefault: 0,
  headPushed: false,
  ahead: 1,
  behind: 0,
  additions: 0,
  deletions: 0,
  operation: null,
  files: [],
  conflicts: [],
  ...overrides,
});

const selectedCommit: GitHistoryCommit = {
  sha: "1111111111111111111111111111111111111111",
  shortSha: "1111111",
  parents: [],
  subject: "Initial commit",
  author: "Dev",
  timestamp: 1_700_000_000,
  head: true,
  refs: [],
};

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

async function renderWorkspace(cwd: string) {
  setGitFeedback(cwd, null);
  await act(async () =>
    root.render(
      createElement(GitGraphWorkspace, {
        cwd,
        commit: selectedCommit,
        graph: createElement("div", null, "graph"),
        onCommit: vi.fn(),
        onBranch: vi.fn(),
        onDirty: vi.fn(),
      }),
    ),
  );
  await act(async () => {});
}

it("refuses to retry a failed Push when another Git client switched branches", async () => {
  const cwd = "/repo-push-branch-changed";
  vi.mocked(gitDiffIndex).mockResolvedValue(makeIndex());
  vi.mocked(gitPush).mockRejectedValueOnce(new Error("remote rejected"));

  await renderWorkspace(cwd);

  const pushBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Push"),
  )!;
  expect(pushBtn).toBeDefined();
  await act(async () => pushBtn.click());
  await act(async () => {});

  expect(gitPush).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Pushing failed");

  // Another Git client switches branches before the user clicks Retry.
  vi.mocked(gitDiffIndex).mockResolvedValue(
    makeIndex({
      branch: "main",
      head: "2222222222222222222222222222222222222222",
      upstream: "origin/main",
    }),
  );

  const retryBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Retry",
  )!;
  expect(retryBtn).toBeDefined();
  await act(async () => retryBtn.click());
  await act(async () => {});

  expect(gitPush).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("branch or HEAD changed");
  expect(
    [...container.querySelectorAll<HTMLButtonElement>("button")].some(
      (button) => button.textContent?.trim() === "Retry",
    ),
  ).toBe(false);
});

it("refuses to retry a failed Push when HEAD changed on the same branch", async () => {
  const cwd = "/repo-push-head-changed";
  vi.mocked(gitDiffIndex).mockResolvedValue(makeIndex());
  vi.mocked(gitPush).mockRejectedValueOnce(new Error("network timeout"));

  await renderWorkspace(cwd);

  const pushBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Push"),
  )!;
  await act(async () => pushBtn.click());
  await act(async () => {});
  expect(gitPush).toHaveBeenCalledTimes(1);

  vi.mocked(gitDiffIndex).mockResolvedValue(
    makeIndex({
      branch: "feature",
      head: "3333333333333333333333333333333333333333",
    }),
  );

  const retryBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Retry",
  )!;
  await act(async () => retryBtn.click());
  await act(async () => {});

  expect(gitPush).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("branch or HEAD changed");
});

it("retries a failed Push when branch and HEAD still match the failed attempt", async () => {
  const cwd = "/repo-push-same-head";
  vi.mocked(gitDiffIndex).mockResolvedValue(makeIndex());
  vi.mocked(gitPush)
    .mockRejectedValueOnce(new Error("temporary network error"))
    .mockResolvedValueOnce(undefined);

  await renderWorkspace(cwd);

  const pushBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Push"),
  )!;
  await act(async () => pushBtn.click());
  await act(async () => {});
  expect(gitPush).toHaveBeenCalledTimes(1);

  const retryBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Retry",
  )!;
  await act(async () => retryBtn.click());
  await act(async () => {});

  expect(gitPush).toHaveBeenCalledTimes(2);
  expect(container.textContent).not.toContain("Pushing failed");
});
