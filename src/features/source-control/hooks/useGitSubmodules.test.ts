// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  FAILED_DISCOVERY_BACKOFF_MS,
  TRANSIENT_DISCOVERY_RETRY_MS,
  resetGitSubmoduleCache,
  useGitSubmodules,
} from "./useGitSubmodules";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  subscribe: vi.fn(() => () => {}),
  watched: false,
}));
vi.mock("../../../platform/tauri/fs", () => ({
  invokeWorkspace: bridge.invoke,
  subscribeGitChanged: bridge.subscribe,
  isGitWatched: () => bridge.watched,
}));
type Found = { paths: string[]; limit: string | null };
const found = (paths: string[], limit: string | null = null): Found => ({ paths, limit });
let root: Root;
let host: HTMLDivElement;
let current: ReturnType<typeof useGitSubmodules>;
function Harness({
  cwd,
  enabled = true,
  includeRepositories = false,
}: {
  cwd: string;
  enabled?: boolean;
  includeRepositories?: boolean;
}) {
  const value = useGitSubmodules([cwd], enabled, includeRepositories);
  useLayoutEffect(() => {
    current = value;
  }, [value]);
  return createElement("span", null, JSON.stringify(value.modules));
}
beforeEach(() => {
  resetGitSubmoduleCache();
  bridge.watched = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  bridge.invoke.mockReset();
  bridge.subscribe.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const render = (cwd: string, enabled = true, includeRepositories = false) =>
  act(async () => root.render(createElement(Harness, { cwd, enabled, includeRepositories })));

it("renders known submodules synchronously on remount while revalidating and stays silent until a retry fails", async () => {
  vi.useFakeTimers();
  try {
    bridge.invoke.mockResolvedValueOnce(["core-pack"]);
    await render("/repo");
    await act(async () => root.unmount());
    root = createRoot(host);
    let reject!: (reason: Error) => void;
    bridge.invoke.mockImplementationOnce(
      () =>
        new Promise<string[]>((_resolve, no) => {
          reject = no;
        }),
    );
    await render("/repo");
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
    await act(async () => reject(new Error("offline")));
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
    // First background failure stays silent while an automatic retry is scheduled.
    expect(current!.error).toBeUndefined();
    bridge.invoke.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TRANSIENT_DISCOVERY_RETRY_MS);
    });
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
    expect(current!.error).toContain("offline");
  } finally {
    vi.useRealTimers();
  }
});

it("recovers silently when a transient background failure succeeds on automatic retry", async () => {
  vi.useFakeTimers();
  try {
    bridge.invoke.mockResolvedValueOnce(["core-pack"]);
    let changed: () => void = () => {};
    bridge.subscribe.mockImplementation(((listener: () => void) => {
      changed = listener;
      return () => {};
    }) as never);
    await render("/repo");
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
    bridge.invoke.mockRejectedValueOnce(new Error("index.lock: File exists"));
    await act(async () => {
      changed();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(current!.error).toBeUndefined();
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
    bridge.invoke.mockResolvedValueOnce(["core-pack", "added"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TRANSIENT_DISCOVERY_RETRY_MS);
    });
    expect(current!.error).toBeUndefined();
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack", "/repo/added"]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps connected-machine identity and last good results on refresh failure or while disabled", async () => {
  bridge.invoke.mockResolvedValueOnce(["core-pack", "core-pack/nested"]);
  const cwd = "remote://mac/Users/me/repo";
  await render(cwd);
  expect(bridge.invoke).toHaveBeenCalledWith("git_submodules", { cwd });
  expect(current!.modules[cwd]).toEqual([`${cwd}/core-pack`, `${cwd}/core-pack/nested`]);
  bridge.invoke.mockRejectedValueOnce(new Error("offline"));
  await act(async () => current!.refresh());
  expect(current!.error).toContain("offline");
  expect(current!.modules[cwd]).toHaveLength(2);
  await render(cwd, false);
  expect(current!.modules[cwd]).toHaveLength(2);
});

it("ignores stale responses after changing projects and retries on focus", async () => {
  let resolveOld!: (value: string[]) => void;
  bridge.invoke.mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        resolveOld = resolve;
      }),
  );
  await render("/old");
  bridge.invoke.mockResolvedValueOnce(["new-module"]);
  await render("/new");
  await act(async () => resolveOld(["old-module"]));
  expect(current!.modules).toEqual({ "/new": ["/new/new-module"] });
  bridge.invoke.mockResolvedValueOnce(["new-module", "another"]);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(current!.modules["/new"]).toHaveLength(2);
});

it("opts into standalone repository discovery without sharing incomplete submodule-only cache entries", async () => {
  bridge.invoke.mockResolvedValueOnce(["core-pack"]);
  await render("/repo");
  expect(bridge.invoke).toHaveBeenLastCalledWith("git_submodules", { cwd: "/repo" });
  let finish!: (value: Found) => void;
  bridge.invoke.mockImplementationOnce(
    () =>
      new Promise<Found>((resolve) => {
        finish = resolve;
      }),
  );
  await render("/repo", true, true);
  expect(bridge.invoke).toHaveBeenLastCalledWith("git_submodules", {
    cwd: "/repo",
    includeRepositories: true,
  });
  expect(current!.modules).toEqual({});
  await act(async () => finish(found(["core-pack", "mobile"])));
  expect(current!.modules).toEqual({ "/repo": ["/repo/core-pack", "/repo/mobile"] });
  bridge.invoke.mockRejectedValueOnce(new Error("Repository discovery timed out"));
  await act(async () => current!.refresh());
  expect(current!.modules["/repo"]).toEqual(["/repo/core-pack", "/repo/mobile"]);
  expect(current!.error).toContain("timed out");
  let finishSubmodules!: (value: string[]) => void;
  bridge.invoke.mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        finishSubmodules = resolve;
      }),
  );
  await render("/repo");
  expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
  await act(async () => finishSubmodules(["core-pack"]));
});

it("keeps repositories found before a size limit and names the limited checkout until a complete scan", async () => {
  bridge.invoke.mockResolvedValueOnce(found(["core-pack", "mobile"], "entries"));
  await render("/repo", true, true);
  expect(current!.modules["/repo"]).toEqual(["/repo/core-pack", "/repo/mobile"]);
  expect(current!.limits).toEqual({ "/repo": "entries" });
  expect(current!.error).toBeUndefined();
  // A failed refresh keeps the last partial inventory and its limit instead of calling it complete.
  bridge.invoke.mockRejectedValueOnce(new Error("offline"));
  await act(async () => current!.refresh());
  expect(current!.modules["/repo"]).toEqual(["/repo/core-pack", "/repo/mobile"]);
  expect(current!.limits).toEqual({ "/repo": "entries" });
  bridge.invoke.mockResolvedValueOnce(found(["core-pack", "mobile"]));
  await act(async () => current!.refresh());
  expect(current!.limits).toEqual({});
});

const repositoryScans = () =>
  bridge.invoke.mock.calls.filter(([, args]) => args?.includeRepositories === true);

it("scans repositories once per checkout, then follows Git changes and focus with gitlinks only", async () => {
  vi.useFakeTimers();
  try {
    bridge.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) =>
      args.includeRepositories ? found(["nested", "standalone"]) : ["nested", "added"],
    );
    let changed: () => void = () => {};
    bridge.subscribe.mockImplementation(((listener: () => void) => {
      changed = listener;
      return () => {};
    }) as never);
    await render("/repo", true, true);
    expect(repositoryScans()).toHaveLength(1);
    // Agents commit continuously: Git changes and focus re-read the index, never the working tree.
    for (let n = 0; n < 3; n++) {
      await act(async () => {
        changed();
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(repositoryScans()).toHaveLength(1);
    expect(bridge.invoke).toHaveBeenCalledWith("git_submodules", { cwd: "/repo" });
    // The new gitlink joins the inventory; the standalone repository stays as scanned.
    expect(current!.modules["/repo"]).toEqual(["/repo/nested", "/repo/standalone", "/repo/added"]);
    // A new mount of the same checkout reuses the session inventory.
    await act(async () => root.unmount());
    root = createRoot(host);
    await render("/repo", true, true);
    expect(repositoryScans()).toHaveLength(1);
    // Only an explicit refresh walks the tree again, and asks a remote Host for a fresh scan.
    await act(async () => current!.refresh());
    expect(repositoryScans()).toHaveLength(2);
    expect(repositoryScans()[1][1]).toEqual({
      cwd: "/repo",
      includeRepositories: true,
      fresh: true,
    });
    expect(current!.modules["/repo"]).toEqual(["/repo/nested", "/repo/standalone"]);
  } finally {
    vi.useRealTimers();
  }
});

it("drops a removed gitlink on a Git change and keeps the inventory when the gitlink refresh fails", async () => {
  vi.useFakeTimers();
  try {
    let links = ["core", "gone"];
    bridge.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) =>
      args.includeRepositories ? found(["core", "gone", "standalone"]) : links,
    );
    let changed: () => void = () => {};
    bridge.subscribe.mockImplementation(((listener: () => void) => {
      changed = listener;
      return () => {};
    }) as never);
    await render("/repo", true, true);
    // The first gitlink read after the scan records what Git then knew.
    await act(async () => {
      changed();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    links = ["core"];
    await act(async () => {
      changed();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(current!.modules["/repo"]).toEqual(["/repo/core", "/repo/standalone"]);
    bridge.invoke.mockRejectedValue(new Error("RPC_TIMEOUT"));
    await act(async () => {
      changed();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(current!.error).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TRANSIENT_DISCOVERY_RETRY_MS);
    });
    expect(current!.error).toContain("RPC_TIMEOUT");
    expect(current!.modules["/repo"]).toEqual(["/repo/core", "/repo/standalone"]);
    expect(repositoryScans()).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("waits out a doubling backoff after a failed discovery unless the owner refreshes", async () => {
  vi.useFakeTimers();
  try {
    bridge.invoke.mockRejectedValue(new Error("RPC_TIMEOUT"));
    let changed: () => void = () => {};
    bridge.subscribe.mockImplementation(((listener: () => void) => {
      changed = listener;
      return () => {};
    }) as never);
    await render("/repo");
    expect(bridge.invoke).toHaveBeenCalledTimes(1);
    expect(current!.error).toBeUndefined();
    // The silent automatic retry fires once; if it also fails, the error surfaces and backoff starts.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TRANSIENT_DISCOVERY_RETRY_MS);
    });
    expect(bridge.invoke).toHaveBeenCalledTimes(2);
    expect(current!.error).toContain("RPC_TIMEOUT");
    // Agents keep committing; none of these restarts the scan that just timed out.
    for (let n = 0; n < 5; n++) {
      await act(async () => {
        changed();
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(bridge.invoke).toHaveBeenCalledTimes(2);
    expect(current!.error).toContain("RPC_TIMEOUT");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FAILED_DISCOVERY_BACKOFF_MS);
      changed();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(bridge.invoke).toHaveBeenCalledTimes(3);
    // The second persistent failure doubles the wait.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FAILED_DISCOVERY_BACKOFF_MS);
      changed();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(bridge.invoke).toHaveBeenCalledTimes(3);
    bridge.invoke.mockResolvedValueOnce(["core-pack"]);
    await act(async () => current!.refresh());
    expect(bridge.invoke).toHaveBeenCalledTimes(4);
    // An explicit refresh also asks a remote Host to skip its shared recent scan.
    expect(bridge.invoke).toHaveBeenLastCalledWith(
      "git_submodules",
      expect.objectContaining({ fresh: true }),
    );
    expect(current!.modules["/repo"]).toEqual(["/repo/core-pack"]);
    expect(current!.error).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the same modules and limits objects when a revalidation finds nothing new", async () => {
  bridge.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) =>
    args.includeRepositories ? found(["core", "standalone"], "entries") : ["core"],
  );
  await render("/repo", true, true);
  const { modules, limits } = current!;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(bridge.invoke).toHaveBeenCalledTimes(3);
  expect(current!.modules).toBe(modules);
  expect(current!.limits).toBe(limits);
});

it("skips focus reloads of a watched checkout unless a Git change arrived while hidden", async () => {
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  let changed: () => void = () => {};
  bridge.subscribe.mockImplementation(((listener: () => void) => {
    changed = listener;
    return () => {};
  }) as never);
  bridge.invoke.mockResolvedValue(["core"]);
  await render("/repo");
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  bridge.watched = true;
  // The `.git` watcher reports gitlink changes itself.
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  hidden = true;
  changed();
  hidden = false;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(bridge.invoke).toHaveBeenCalledTimes(2);
  // The missed change is caught up once.
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(bridge.invoke).toHaveBeenCalledTimes(2);
  vi.restoreAllMocks();
});
