// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { gitBranches } = vi.hoisted(() => ({ gitBranches: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  gitBranches,
  subscribeGitChanged: () => () => undefined,
}));
vi.mock("../hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: undefined, refresh: async () => true }),
}));

import { adoptRemoteMachineInventory } from "../../connections/model/connections";
import { recordRemoteConnection, resetRemoteHealth } from "../../connections/model/remoteHealth";
import { remotePath } from "../../connections/model/remoteProjects";
import { BranchManagerDialog } from "./BranchManagerDialog";
import { BranchPicker } from "./BranchPicker";

const MACHINE = { id: "m1", name: "Desk", endpoint: "http://desk", environmentId: "env" };
const SECOND = { id: "m2", name: "Lab", endpoint: "http://lab", environmentId: "env2" };
const CWD = remotePath("env", "G:/Projects/app");
const CWD3 = remotePath("env", "G:/Projects/failing");
const CWD4 = remotePath("env", "G:/Projects/plain");
const CWD2 = remotePath("env2", "G:/Projects/other");
const repo = { current: "feature", detached: false, branches: [] };
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRemoteHealth();
  adoptRemoteMachineInventory([MACHINE, SECOND]);
  gitBranches.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  adoptRemoteMachineInventory([]);
  vi.unstubAllGlobals();
});

const trigger = () => container.querySelector("button");
const render = (cwd: string) =>
  act(async () => root.render(createElement(BranchPicker, { cwd, enabled: true })));

it("keeps the last known branch, unverified, while the machine is unreachable, then recovers", async () => {
  gitBranches.mockResolvedValue(repo);
  await render(CWD);
  expect(trigger()?.textContent).toContain("feature");

  await act(async () => recordRemoteConnection("env", "Machine is unreachable"));
  expect(trigger()?.textContent).toContain("feature");
  expect(trigger()?.textContent).not.toContain("No repo");
  expect(trigger()?.disabled).toBe(true);

  gitBranches.mockResolvedValue({ ...repo, current: "main" });
  const { notifyRemoteRecovered } = await import("../../connections/model/remoteHealth");
  await act(async () => notifyRemoteRecovered("env"));
  await act(async () => undefined);
  expect(trigger()?.textContent).toContain("main");
  expect(trigger()?.disabled).toBe(false);
});

it("shows Unavailable, not No repo, when the machine is unreachable and nothing was cached", async () => {
  await act(async () => recordRemoteConnection("env2", "Machine is unreachable"));
  await render(CWD2);
  expect(trigger()?.textContent).toContain("Unavailable");
  expect(trigger()?.textContent).not.toContain("No repo");
});

it("shows Unavailable when a remote read fails instead of reporting no repository", async () => {
  gitBranches.mockRejectedValue(new Error("boom"));
  await render(CWD3);
  expect(trigger()?.textContent).toContain("Unavailable");
  expect(trigger()?.textContent).not.toContain("No repo");
});

it("holds the branch place without a second Loading text while the first read runs", async () => {
  let answer!: (value: typeof repo) => void;
  gitBranches.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await render(remotePath("env", "G:/Projects/slow"));
  expect(trigger()?.textContent).toBe("");
  expect(trigger()?.getAttribute("aria-label")).toBe("Loading branch");
  expect(trigger()?.getAttribute("aria-busy")).toBe("true");
  expect(trigger()?.getAttribute("aria-disabled")).toBe("true");

  await act(async () => answer(repo));
  expect(trigger()?.textContent).toContain("feature");
  expect(trigger()?.getAttribute("aria-busy")).toBeNull();
  expect(trigger()?.disabled).toBe(false);
});

it("still says No repo when a successful read reports no repository", async () => {
  gitBranches.mockResolvedValue(null);
  await render(CWD4);
  expect(trigger()?.textContent).toContain("No repo");
});

it("shows Unavailable with retry on local read failure instead of No repo, then recovers", async () => {
  const localCwd = "/local-branch-failure";
  gitBranches.mockRejectedValueOnce(new Error("fatal: detected dubious ownership in repository"));
  await render(localCwd);
  expect(trigger()?.textContent).toContain("Unavailable");
  expect(trigger()?.textContent).not.toContain("No repo");
  expect(trigger()?.getAttribute("aria-label")).toBe("Couldn’t load branches for this project.");
  expect(trigger()?.disabled).toBe(false);

  await act(async () => trigger()!.click());
  expect(document.body.textContent).toContain("Couldn’t load branches for this project.");
  expect(document.body.textContent).not.toContain("No branches");

  gitBranches.mockResolvedValueOnce({
    current: "main",
    detached: false,
    branches: [{ name: "main", current: true, remote: null }],
  });
  const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Try again",
  )!;
  expect(retry).toBeDefined();
  await act(async () => retry.click());
  await act(async () => undefined);
  expect(trigger()?.textContent).toContain("main");
  expect(document.body.textContent).not.toContain("Couldn’t load branches for this project.");
});

it("shows load error with retry in BranchManagerDialog for uncached and cached failures and recovers without remount", async () => {
  const localCwd = "/local-branch-manager-recovery";
  gitBranches.mockRejectedValueOnce(new Error("permission denied"));
  await act(async () =>
    root.render(createElement(BranchManagerDialog, { cwd: localCwd, onClose: vi.fn() })),
  );
  expect(document.body.textContent).toContain("Couldn’t load branches for this project.");
  expect(document.body.textContent).not.toContain("No branches");

  // Retry recovers without remounting the dialog.
  gitBranches.mockResolvedValueOnce({
    current: "main",
    detached: false,
    branches: [
      { name: "main", current: true, remote: null },
      { name: "develop", current: false, remote: null },
    ],
  });
  const retryUncached = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Try again",
  )!;
  await act(async () => retryUncached.click());
  await act(async () => undefined);
  expect(document.body.textContent).toContain("develop");
  expect(document.body.textContent).not.toContain("Couldn’t load branches for this project.");

  // Cached failure preserves loaded branches while showing refresh failure and retry.
  gitBranches.mockRejectedValueOnce(new Error("git timed out"));
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(createElement(BranchManagerDialog, { cwd: localCwd, onClose: vi.fn() })),
  );
  expect(document.body.textContent).toContain("develop");
  expect(document.body.textContent).toContain(
    "Couldn’t refresh Branches. Showing last loaded data.",
  );

  // Retry clears the cached-failure banner and updates branches without remounting.
  gitBranches.mockResolvedValueOnce({
    current: "main",
    detached: false,
    branches: [
      { name: "main", current: true, remote: null },
      { name: "develop", current: false, remote: null },
      { name: "release", current: false, remote: null },
    ],
  });
  const retryCached = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Try again",
  )!;
  await act(async () => retryCached.click());
  await act(async () => undefined);
  expect(document.body.textContent).toContain("release");
  expect(document.body.textContent).not.toContain(
    "Couldn’t refresh Branches. Showing last loaded data.",
  );
});
