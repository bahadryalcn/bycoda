// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupGitPopover } from "./GroupGitPopover";

const mocks = vi.hoisted(() => ({
  gitDiffIndex: vi.fn(),
  available: new Map<string, boolean>(),
  listeners: new Set<() => void>(),
  applyProjectDiffStats: vi.fn(),
}));

vi.mock("../../../platform/tauri/fs", () => ({
  gitDiffIndex: mocks.gitDiffIndex,
  basename: (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path,
}));
vi.mock("../../connections/public/machineAvailability", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  };
  return {
    readMachineAvailability: (cwd: string) => ({
      available: mocks.available.get(cwd) ?? true,
    }),
    useMachineReasons: (environments: readonly string[]) =>
      useSyncExternalStore(subscribe, () =>
        environments
          .map((id) =>
            [...mocks.available].some(([cwd, up]) => !up && cwd.startsWith(`remote://${id}/`))
              ? "offline"
              : "",
          )
          .join(","),
      ).split(","),
  };
});
vi.mock("../../source-control/public/useProjectDiffStats", () => ({
  applyProjectDiffStats: mocks.applyProjectDiffStats,
}));

function makeIndex(branch: string, files: number) {
  return {
    repository: true,
    branch,
    head: "a".repeat(40),
    files: Array.from({ length: files }, (_, i) => ({
      path: `f${i}.ts`,
      relative: `f${i}.ts`,
      status: "modified",
      additions: 1,
      deletions: 0,
      staged: false,
      unstaged: true,
    })),
    additions: files,
    deletions: 0,
    remote: "origin",
    upstream: `origin/${branch}`,
    defaultBranch: "main",
    ahead: 1,
    behind: 0,
    aheadOfDefault: 1,
    headPushed: false,
    conflicts: [],
    operation: null,
  };
}

let root: Root;
let container: HTMLDivElement;
let anchorEl: HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  localStorage.setItem("bycoda.language", "en");
  mocks.gitDiffIndex.mockReset();
  mocks.available.clear();
  mocks.listeners.clear();
  mocks.applyProjectDiffStats.mockReset();
  container = document.createElement("div");
  anchorEl = document.createElement("button");
  document.body.append(anchorEl, container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  anchorEl.remove();
  vi.unstubAllGlobals();
});

describe("GroupGitPopover", () => {
  it("shows unavailable machines as Offline at once, loads other machines independently, and reloads when available", async () => {
    const offlineRemote = "remote://mac-off/work/offline-app";
    const slowRemote = "remote://win-slow/work/slow-app";
    const localProject = "/work/local-app";

    mocks.available.set(offlineRemote, false);
    mocks.available.set(slowRemote, true);
    mocks.available.set(localProject, true);

    const slowPending = Promise.withResolvers<ReturnType<typeof makeIndex>>();
    mocks.gitDiffIndex.mockImplementation((path: string) => {
      if (path === slowRemote) return slowPending.promise;
      if (path === localProject) return Promise.resolve(makeIndex("main", 2));
      if (path === offlineRemote) return Promise.resolve(makeIndex("feat", 3));
      return Promise.resolve(makeIndex("main", 0));
    });

    await act(async () =>
      root.render(
        createElement(GroupGitPopover, {
          anchor: { current: anchorEl },
          name: "Work",
          paths: [offlineRemote, slowRemote, localProject],
          onSelect: vi.fn(),
          onDismiss: vi.fn(),
        }),
      ),
    );

    const dialog = document.querySelector('[role="dialog"]')!;
    const rows = [...dialog.querySelectorAll("li")];
    // Offline machine is marked Offline immediately and never calls gitDiffIndex.
    expect(rows[0]!.textContent).toContain("offline-app");
    expect(rows[0]!.textContent).toContain("Offline");
    expect(mocks.gitDiffIndex).not.toHaveBeenCalledWith(offlineRemote);

    // Local machine finishes even while the other remote machine's read is still pending.
    expect(rows[2]!.textContent).toContain("local-app");
    expect(rows[2]!.textContent).toContain("main");
    expect(rows[2]!.textContent).toContain("2");

    // When the offline machine comes back online, its row reloads without re-fetching ready rows.
    mocks.available.set(offlineRemote, true);
    await act(async () => {
      for (const listener of mocks.listeners) listener();
    });
    expect(mocks.gitDiffIndex).toHaveBeenCalledWith(offlineRemote);
    expect(mocks.gitDiffIndex.mock.calls.filter(([path]) => path === localProject)).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("feat");
    expect(rows[0]!.textContent).toContain("3");

    slowPending.resolve(makeIndex("dev", 1));
    await act(async () => {
      await slowPending.promise;
    });
    expect(rows[1]!.textContent).toContain("dev");
  });

  it("shows readable failure and retries only the failed row without reloading ready or offline rows", async () => {
    const offlineRemote = "remote://mac-off/work/offline-app";
    const failingLocal = "/work/failing-app";
    const readyLocal = "/work/ready-app";

    mocks.available.set(offlineRemote, false);
    mocks.available.set(failingLocal, true);
    mocks.available.set(readyLocal, true);

    mocks.gitDiffIndex.mockImplementation((path: string) => {
      if (path === failingLocal)
        return Promise.reject(
          new Error("Host rejected request: [RPC_TIMEOUT] Host did not answer within 15 s"),
        );
      if (path === readyLocal) return Promise.resolve(makeIndex("main", 1));
      return Promise.resolve(makeIndex("feat", 0));
    });

    await act(async () =>
      root.render(
        createElement(GroupGitPopover, {
          anchor: { current: anchorEl },
          name: "Work",
          paths: [offlineRemote, failingLocal, readyLocal],
          onSelect: vi.fn(),
          onDismiss: vi.fn(),
        }),
      ),
    );

    const dialog = document.querySelector('[role="dialog"]')!;
    const rows = [...dialog.querySelectorAll("li")];
    expect(rows[1]!.textContent).not.toContain("no git info");
    expect(rows[1]!.textContent).toContain("This computer didn’t answer in time.");
    expect(mocks.gitDiffIndex.mock.calls.filter(([p]) => p === readyLocal)).toHaveLength(1);
    expect(mocks.gitDiffIndex).not.toHaveBeenCalledWith(offlineRemote);

    mocks.gitDiffIndex.mockImplementation((path: string) => {
      if (path === failingLocal) return Promise.resolve(makeIndex("recovered", 4));
      return Promise.resolve(makeIndex("main", 1));
    });

    const retry = [...rows[1]!.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    )!;
    expect(retry).toBeDefined();
    await act(async () => retry.click());
    await act(async () => {});

    expect(rows[1]!.textContent).toContain("recovered");
    expect(rows[1]!.textContent).toContain("4");
    expect(mocks.gitDiffIndex.mock.calls.filter(([p]) => p === readyLocal)).toHaveLength(1);
    expect(mocks.gitDiffIndex).not.toHaveBeenCalledWith(offlineRemote);
  });
});
