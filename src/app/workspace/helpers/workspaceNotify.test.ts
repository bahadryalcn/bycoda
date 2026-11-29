import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notifyGitChanged: vi.fn(),
  notifyDirsChanged: vi.fn(),
  invalidateProjectFiles: vi.fn(),
  nudgeWatchedFiles: vi.fn(),
  invalidateWatchedFiles: vi.fn(),
  notifyReviewChanged: vi.fn(),
}));
vi.mock("../../../platform/tauri/fs", () => ({ notifyGitChanged: mocks.notifyGitChanged }));
vi.mock("../../../features/files/model/fileTree", () => ({
  notifyDirsChanged: mocks.notifyDirsChanged,
}));
vi.mock("../../../features/files/model/fileIndex", () => ({
  invalidateProjectFiles: mocks.invalidateProjectFiles,
}));
vi.mock("../../../features/files/model/fileWatch", () => ({
  nudgeWatchedFiles: mocks.nudgeWatchedFiles,
  invalidateWatchedFiles: mocks.invalidateWatchedFiles,
}));
vi.mock("../../../features/sessions/model/checkpoint", () => ({
  notifyReviewChanged: mocks.notifyReviewChanged,
}));
import { notifyFinishedWorkspace, nudgeOpenEditors } from "./workspaceNotify";
import type { HarnessEvent } from "../../../integrations/harness";

const defer = (callback: () => void, delay: number) => void setTimeout(callback, delay);
const shell = (callId: string): HarnessEvent =>
  ({ type: "tool.updated", callId, kind: "execute", status: "completed" }) as HarnessEvent;

beforeEach(() => {
  vi.useFakeTimers();
  Object.values(mocks).forEach((mock) => mock.mockClear());
});
afterEach(() => vi.useRealTimers());

it("refreshes git and the file tree once after a burst of finished tool calls", () => {
  for (let index = 0; index < 8; index += 1) nudgeOpenEditors(shell(`c${index}`), "/repo", defer);
  expect(mocks.notifyGitChanged).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(mocks.notifyGitChanged).toHaveBeenCalledOnce();
  expect(mocks.notifyGitChanged).toHaveBeenCalledWith("/repo", "index");
  expect(mocks.notifyDirsChanged).toHaveBeenCalledOnce();
  // Open editors are still told right away.
  expect(mocks.nudgeWatchedFiles).toHaveBeenCalled();
});

it("lets the turn's own refresh replace a pending per-tool one", () => {
  nudgeOpenEditors(shell("c1"), "/repo", defer);
  notifyFinishedWorkspace("s", "/repo", defer, "git-first");
  expect(mocks.notifyGitChanged).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1000);
  expect(mocks.notifyGitChanged).toHaveBeenCalledOnce();
});
