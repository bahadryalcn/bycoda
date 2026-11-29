// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitChangedFile, GitDiffIndex } from "../../../platform/tauri/fs";

const { gitDiffIndex } = vi.hoisted(() => ({ gitDiffIndex: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  gitDiffIndex,
}));

import { resetGitIndexStore } from "../model/gitIndexStore";
import { useDiffIndex } from "./useDiffIndex";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  resetGitIndexStore();
  gitDiffIndex.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const file = (relative: string, additions = 1): GitChangedFile => ({
  path: `/local/reuse/${relative}`,
  relative,
  status: "modified",
  additions,
  deletions: 0,
  staged: false,
  unstaged: true,
});
const index = (files: GitChangedFile[], ahead = 0): GitDiffIndex =>
  ({
    repository: true,
    branch: "main",
    head: "abc",
    files,
    additions: files.reduce((sum, value) => sum + value.additions, 0),
    deletions: 0,
    ahead,
  }) as GitDiffIndex;

async function mountAndRecheck(first: GitDiffIndex, second: GitDiffIndex, cwd: string) {
  const panel = createRef<HTMLDivElement>();
  let shown: ReturnType<typeof useDiffIndex> | undefined;
  const Probe = () => {
    shown = useDiffIndex(cwd, true, true, panel);
    return null;
  };
  gitDiffIndex.mockResolvedValueOnce(first);
  await act(async () => root.render(createElement(Probe)));
  const before = shown!.index!;
  gitDiffIndex.mockResolvedValueOnce(second);
  vi.setSystemTime(Date.now() + 5_000);
  await act(async () => shown!.recheck());
  return { before, after: shown!.index! };
}

// Every read built new file objects, so a refresh that changed one file re-rendered every
// memoized row and rebuilt the folder tree.
it("keeps the file objects a refresh did not change", async () => {
  const { before, after } = await mountAndRecheck(
    index([file("a.ts"), file("b.ts")]),
    index([file("a.ts"), file("b.ts", 5)]),
    "/local/reuse-one",
  );
  expect(after.files[1].additions).toBe(5);
  expect(after.files[0]).toBe(before.files[0]);
  expect(after.files[1]).not.toBe(before.files[1]);
});

it("keeps the file list itself when only the refs changed", async () => {
  const { before, after } = await mountAndRecheck(
    index([file("a.ts"), file("b.ts")]),
    index([file("a.ts"), file("b.ts")], 2),
    "/local/reuse-refs",
  );
  expect(after.ahead).toBe(2);
  expect(after.files).toBe(before.files);
});
