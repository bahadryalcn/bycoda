// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { invokeWorkspace, subscribeGitChanged } = vi.hoisted(() => ({
  invokeWorkspace: vi.fn(),
  subscribeGitChanged: vi.fn((_listener: () => void) => () => undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), isTauri: () => false }));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  invokeWorkspace,
  subscribeGitChanged,
}));

import {
  resetProjectWorktreesCache,
  syncWorktreeCheckoutStatus,
  useProjectWorktrees,
} from "./useProjectWorktrees";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetProjectWorktreesCache();
  invokeWorkspace.mockReset();
  subscribeGitChanged.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resetProjectWorktreesCache();
  vi.unstubAllGlobals();
});

it("immediately updates worktree dirty/unpushed status when live checkout observations arrive", async () => {
  invokeWorkspace.mockResolvedValueOnce({
    defaultRoot: "/trees",
    worktrees: [
      {
        path: "/repo",
        branch: "main",
        head: "aaa",
        isMain: true,
        missing: false,
        dirty: true,
        unpushed: 2,
      },
      {
        path: "/trees/a",
        branch: "feat/a",
        head: "bbb",
        isMain: false,
        missing: false,
        dirty: true,
        unpushed: 1,
      },
    ],
  });
  let shown: ReturnType<typeof useProjectWorktrees> | undefined;
  const Probe = () => {
    shown = useProjectWorktrees("/repo");
    return null;
  };
  await act(async () => root.render(createElement(Probe)));
  expect(shown?.data?.worktrees[0].dirty).toBe(true);
  expect(shown?.data?.worktrees[0].unpushed).toBe(2);

  await act(async () => {
    syncWorktreeCheckoutStatus("/repo", { dirty: false, unpushed: 0 });
  });
  expect(shown?.data?.worktrees[0].dirty).toBe(false);
  expect(shown?.data?.worktrees[0].unpushed).toBe(0);
  // Sibling worktree remains untouched.
  expect(shown?.data?.worktrees[1].dirty).toBe(true);
});

it("does not allow a slow in-flight worktree probe to overwrite a fresher clean status", async () => {
  const slow = Promise.withResolvers<{ defaultRoot: string; worktrees: unknown[] }>();
  invokeWorkspace.mockReturnValueOnce(slow.promise);
  let shown: ReturnType<typeof useProjectWorktrees> | undefined;
  const Probe = () => {
    shown = useProjectWorktrees("/repo");
    return null;
  };
  await act(async () => root.render(createElement(Probe)));

  // While git_worktrees is still running, live index reports /repo is clean.
  await act(async () => {
    syncWorktreeCheckoutStatus("/repo", { dirty: false, unpushed: 0 });
  });

  // Slow worktree probe finally answers with stale dirty: true.
  await act(async () =>
    slow.resolve({
      defaultRoot: "/trees",
      worktrees: [
        {
          path: "/repo",
          branch: "main",
          head: "aaa",
          isMain: true,
          missing: false,
          dirty: true,
          unpushed: 3,
        },
      ],
    }),
  );

  expect(shown?.data?.worktrees[0].dirty).toBe(false);
  expect(shown?.data?.worktrees[0].unpushed).toBe(0);
});
