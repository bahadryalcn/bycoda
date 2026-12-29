// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { gitBranches, subscribeGitChanged } = vi.hoisted(() => ({
  gitBranches: vi.fn(),
  subscribeGitChanged: vi.fn((_listener: () => void) => () => {}),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  gitBranches,
  subscribeGitChanged,
  isGitWatched: () => true,
}));
vi.mock("../../connections/model/remoteHealth", () => ({
  reportRemoteLoad: vi.fn(),
  subscribeRemoteRecovered: () => () => undefined,
}));
vi.mock("../../projects/model/recents", () => ({ isRemoteProjectPath: () => false }));

import { resetGitResourceCache, useGitResource } from "./useGitResource";
import { useProjectBranchesState } from "./useProjectBranches";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetGitResourceCache();
  gitBranches.mockReset();
  subscribeGitChanged.mockClear();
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

it("keeps a five-second Host restart quiet and retries a failed Git read past the refresh interval", async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const read = vi.fn(async () => {
    if (Date.now() - started < 5_000) throw new Error("Host is stopping.");
    return "fresh";
  });
  function View() {
    const result = useGitResource("/restart", "git-restart", true, read, false, 60_000);
    return createElement("output", null, result.error ?? (result.data || "waiting"));
  }
  await act(async () => root.render(createElement(View)));
  expect(container.textContent).toBe("waiting");
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(container.textContent).toBe("waiting");
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  expect(container.textContent).toBe("waiting");
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(container.textContent).toBe("fresh");
  expect(read).toHaveBeenCalledTimes(3);
});

it("settles loading when a cached resource remounts inside its refresh interval", async () => {
  const read = vi.fn(async () => "cached result");
  function View() {
    const resource = useGitResource("/resource", "resource", true, read, false, 60_000);
    return createElement("output", null, `${resource.loading}:${resource.data}`);
  }
  await act(async () => root.render(createElement(View)));
  expect(container.textContent).toBe("false:cached result");
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(View)));
  expect(read).toHaveBeenCalledTimes(1);
  expect(container.textContent).toBe("false:cached result");
});

it("reads again after remount if the size estimate could not visit every node", async () => {
  const read = vi.fn(async () => Array<number>(50_000).fill(0));
  function View() {
    const resource = useGitResource("/large", "large", true, read, false, 60_000);
    return createElement("output", null, resource.data?.length);
  }
  await act(async () => root.render(createElement(View)));
  expect(container.textContent).toBe("50000");
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(View)));
  expect(read).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe("50000");
});

it("ends manual refresh progress before a queued watcher read of uncacheable data", async () => {
  const largeResult = Array<number>(50_000).fill(0);
  let finishRefresh!: (result: number[]) => void;
  let finishWatcher!: (result: number[]) => void;
  const read = vi
    .fn<() => Promise<number[]>>()
    .mockResolvedValueOnce([0])
    .mockImplementationOnce(() => new Promise((resolve) => (finishRefresh = resolve)))
    .mockImplementationOnce(() => new Promise((resolve) => (finishWatcher = resolve)));
  let refresh!: () => void;
  function View() {
    const resource = useGitResource("/large", "large", true, read);
    refresh = resource.refresh;
    return createElement("output", null, `${resource.loading}:${resource.data?.length}`);
  }
  await act(async () => root.render(createElement(View)));
  await act(async () => refresh());
  expect(container.textContent).toBe("true:1");
  await act(async () => subscribeGitChanged.mock.calls.at(-1)![0]());
  await act(async () => finishRefresh(largeResult));
  expect(read).toHaveBeenCalledTimes(3);
  expect(container.textContent).toBe("false:50000");
  await act(async () => finishWatcher([0, 1]));
  expect(container.textContent).toBe("false:2");
});

it("does not force a fresh cached resource after manually refreshing a different key", async () => {
  const readA = vi.fn(async () => "A");
  const readB = vi.fn(async () => "B");
  let key = "B";
  let resource: ReturnType<typeof useGitResource<string>>;
  function View() {
    resource = useGitResource("/switch", key, true, key === "A" ? readA : readB, false, 60_000);
    return null;
  }
  await act(async () => root.render(createElement(View)));
  key = "A";
  await act(async () => root.render(createElement(View)));
  await act(async () => resource.refresh());
  expect(readA).toHaveBeenCalledTimes(2);
  key = "B";
  await act(async () => root.render(createElement(View)));
  expect(resource!.data).toBe("B");
  expect(readB).toHaveBeenCalledTimes(1);
});

it.each(["resolve", "reject"] as const)(
  "follows a sibling's newer forced read when the superseded read later %ss",
  async (olderOutcome) => {
    let resolveOld!: (value: string) => void;
    let rejectOld!: (reason: Error) => void;
    let resolveNew!: (value: string) => void;
    const read = vi
      .fn<() => Promise<string>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            resolveOld = resolve;
            rejectOld = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNew = resolve;
          }),
      );
    const resources: ReturnType<typeof useGitResource<string>>[] = [];
    function View({ index }: { index: number }) {
      resources[index] = useGitResource("/shared", "shared", true, read, false);
      return createElement("output", null, `${resources[index].data}:${resources[index].error}`);
    }
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(View, { index: 0 }),
          createElement(View, { index: 1 }),
        ),
      ),
    );
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => resources[1].refresh());
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => resolveNew("latest"));
    await act(async () =>
      olderOutcome === "resolve"
        ? resolveOld("obsolete")
        : rejectOld(new Error("obsolete failure")),
    );
    expect(resources.map((resource) => resource.data)).toEqual(["latest", "latest"]);
    expect(resources.map((resource) => resource.error)).toEqual([null, null]);
  },
);

it("preserves the newer forced failure for consumers awaiting superseded success", async () => {
  let resolveOld!: (value: string) => void;
  const read = vi
    .fn<() => Promise<string>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockRejectedValueOnce(new Error("current failure"));
  const resources: ReturnType<typeof useGitResource<string>>[] = [];
  function View({ index }: { index: number }) {
    resources[index] = useGitResource("/shared-error", "shared-error", true, read, false);
    return null;
  }
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(View, { index: 0 }),
        createElement(View, { index: 1 }),
      ),
    ),
  );
  await act(async () => resources[1].refresh());
  await act(async () => resolveOld("obsolete"));
  expect(resources.map((resource) => resource.data)).toEqual([null, null]);
  expect(resources.map((resource) => resource.error)).toEqual([
    "current failure",
    "current failure",
  ]);
});

it.each(["success", "failure"] as const)(
  "follows the latest %s across completed replacements while an older shared read remains pending",
  async (latestOutcome) => {
    let resolveOld!: (value: string) => void;
    const read = vi
      .fn<() => Promise<string>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce("intermediate");
    if (latestOutcome === "success") read.mockResolvedValueOnce("latest");
    else read.mockRejectedValueOnce(new Error("latest failure"));
    const resources: ReturnType<typeof useGitResource<string>>[] = [];
    function View({ index }: { index: number }) {
      resources[index] = useGitResource("/completion-gap", "completion-gap", true, read, false);
      return null;
    }
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(View, { index: 0 }),
          createElement(View, { index: 1 }),
        ),
      ),
    );
    await act(async () => resources[1].refresh());
    expect(resources[1].data).toBe("intermediate");
    await act(async () => resources[1].refresh());
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => resolveOld("obsolete"));
    if (latestOutcome === "success") {
      expect(resources.map((resource) => resource.data)).toEqual(["latest", "latest"]);
      expect(resources.map((resource) => resource.error)).toEqual([null, null]);
    } else {
      expect(resources.map((resource) => resource.error)).toEqual([
        "latest failure",
        "latest failure",
      ]);
      expect(resources[0].data).toBeNull();
      expect(resources[1].data).toBe("intermediate");
    }
  },
);

it("re-reads branches when a checkout notification arrives during a read", async () => {
  let first!: (value: unknown) => void;
  let second!: (value: unknown) => void;
  gitBranches
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          second = resolve;
        }),
    );
  function View() {
    const state = useProjectBranchesState("/branch-notification-during-read", true);
    return createElement("output", null, state.branches?.current ?? "loading");
  }
  await act(async () => root.render(createElement(View)));
  const changed = subscribeGitChanged.mock.calls[0]?.[0] as unknown as () => void;
  await act(async () => {
    changed();
    changed();
  });
  expect(gitBranches).toHaveBeenCalledTimes(1);
  await act(async () => first({ current: "main", detached: false, branches: [] }));
  expect(gitBranches).toHaveBeenCalledTimes(2);
  await act(async () => second({ current: "feature", detached: false, branches: [] }));
  expect(container.textContent).toBe("feature");
});

it("renders branch readers again for a manual refresh but not for an unchanged background read", async () => {
  const same = { current: "main", detached: false, branches: [] };
  gitBranches.mockResolvedValue(same);
  const seen: Array<boolean | undefined> = [];
  let refresh!: () => Promise<void>;
  function View() {
    const state = useProjectBranchesState("/quiet-branch-read", true);
    seen.push(state.refreshing);
    refresh = state.refresh!;
    return createElement("output", null, state.branches?.current ?? "loading");
  }
  await act(async () => root.render(createElement(View)));
  expect(container.textContent).toBe("main");
  const renders = seen.length;
  const changed = subscribeGitChanged.mock.calls[0]?.[0] as unknown as () => void;
  await act(async () => changed());
  expect(gitBranches).toHaveBeenCalledTimes(2);
  expect(seen).toHaveLength(renders);
  await act(async () => refresh());
  expect(gitBranches).toHaveBeenCalledTimes(3);
  expect(seen.slice(renders)).toContain(true);
  expect(seen.at(-1)).toBe(false);
});
