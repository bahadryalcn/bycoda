// @vitest-environment happy-dom
import { chooseSelect, selectTrigger } from "../../../shared/ui/Select.test-support";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../model/workspaceClient", async (original) => ({
  ...(await original<typeof import("../model/workspaceClient")>()),
  resolveWorkspaceContext: async (cwd: string) => ({
    cwd,
    projectId: "project",
    environmentId: "env",
  }),
  getWorkspaceCapabilities: async () => [
    "workspaces.managed.v1",
    "workspaces.policy.v1",
    "workspaces.lifecycle.v1",
  ],
  workspaceRequest: vi.fn(),
}));

import type { ManagedWorkspace } from "../model/contracts";
import type { Session } from "../../sessions/model/session";
import { workspaceRequest } from "../model/workspaceClient";
import { WorkspacePolicySettings, workspacePolicyDiskErrors } from "./WorkspacePolicySettings";

const GIB = 1_073_741_824;
const policyAt = (revision: number, defaultMode: "current" | "worktree", scopes = ["host"]) => ({
  revision,
  resolved: {
    appliedScopes: scopes,
    policy: {
      defaultMode,
      pinned: false,
      retention: {
        active: "never",
        idle: "never",
        finished: "never",
        merged: "never",
        abandoned: "never",
      },
      disk: { budgetBytes: 10 * GIB, warningRatio: 0.8, minimumFreeBytes: 5 * GIB },
    },
  },
});
const storageStatus = (materializedBytes: number) => ({
  root: "/storage",
  materializedBytes,
  budgetBytes: 10 * GIB,
  warningRatio: 0.8,
  freeBytes: 50 * GIB,
  sharedCacheBytes: 0,
  recoveryBytes: 0,
  requiredFreeBytes: 5 * GIB,
  materialization: "allowed",
  missingPaths: [],
});

let container: HTMLDivElement;
let root: Root;
let hostPolicy = policyAt(1, "current");
let storageFails: boolean | Error = false;
let storageBytes = 2 * GIB;
let inventory: ManagedWorkspace[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  hostPolicy = policyAt(1, "current");
  storageFails = false;
  storageBytes = 2 * GIB;
  inventory = [];
  vi.mocked(workspaceRequest).mockImplementation((async (method: string) => {
    if (method === "workspaces.list") return inventory;
    if (method === "projects.workspacePolicy.get") return hostPolicy;
    if (method === "workspaces.storage.status") {
      if (storageFails)
        throw storageFails instanceof Error ? storageFails : new Error("storage probe failed");
      return storageStatus(storageBytes);
    }
    throw new Error(`unexpected ${method}`);
  }) as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const button = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === text,
  );
const pinBox = () =>
  container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Pin workspaces"]')!;
const mount = () =>
  act(async () => root.render(createElement(WorkspacePolicySettings, { cwd: "/repo" })));

it("mirrors the Host rule that every disk amount must be positive", () => {
  const disk = { budgetBytes: 10 * GIB, warningRatio: 0.8, minimumFreeBytes: 5 * GIB };
  expect(workspacePolicyDiskErrors(disk)).toEqual({});
  expect(workspacePolicyDiskErrors({ ...disk, minimumFreeBytes: 0 }).minimumFree).toBeTruthy();
  expect(
    workspacePolicyDiskErrors({ ...disk, minimumFreeBytes: Number.NaN }).minimumFree,
  ).toBeTruthy();
  expect(workspacePolicyDiskErrors({ ...disk, budgetBytes: 0.5 }).budget).toBeTruthy();
  expect(workspacePolicyDiskErrors({ ...disk, warningRatio: 1.5 }).warning).toBeTruthy();
});

it("keeps an unsaved policy draft through refresh and asks before adopting a newer Host revision", async () => {
  await mount();
  await act(async () => pinBox().click());
  expect(pinBox().getAttribute("aria-checked")).toBe("true");
  expect(button("Save")!.disabled).toBe(false);

  hostPolicy = policyAt(2, "worktree");
  await act(async () => button("Refresh workspace status")!.click());
  expect(pinBox().getAttribute("aria-checked")).toBe("true");
  expect(container.textContent).toContain("The saved policy changed while you were editing");
  expect(button("Save")!.disabled).toBe(true);

  await act(async () => button("Reload bycoda policy")!.click());
  expect(pinBox().getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).not.toContain("The saved policy changed while you were editing");
});

it("adopts a newer Host policy silently when there is nothing unsaved", async () => {
  await mount();
  hostPolicy = policyAt(2, "worktree", ["host", "project"]);
  await act(async () => button("Refresh workspace status")!.click());
  expect(container.textContent).toContain("Reset to bycoda defaults");
  expect(container.textContent).not.toContain("The saved policy changed while you were editing");
});

it("labels stale storage on its own section and retries it without touching the policy draft", async () => {
  await mount();
  await act(async () => pinBox().click());
  expect(container.textContent).toContain("Workspace storage");

  storageFails = true;
  await act(async () => button("Refresh workspace status")!.click());
  const stale = "Couldn’t refresh Workspace storage. Showing last loaded data.";
  expect(container.textContent).toContain(stale);
  expect(container.textContent).not.toContain("storage probe failed");
  await act(async () => button("Details")!.click());
  expect(document.querySelector("pre")?.textContent).toContain("storage probe failed");
  // The last good storage reading and the unsaved edit both survive.
  expect(container.textContent).toContain("2.0 GiB / 10.0 GiB");
  expect(pinBox().getAttribute("aria-checked")).toBe("true");

  storageFails = false;
  storageBytes = 1 * GIB;
  await act(async () => button("Retry")!.click());
  expect(container.textContent).not.toContain(stale);
  expect(container.textContent).toContain("1.0 GiB / 10.0 GiB");
  expect(pinBox().getAttribute("aria-checked")).toBe("true");
});

it("shows localized timeout guidance for a timed-out stage while keeping raw diagnostics in Details", async () => {
  await mount();
  await act(async () => pinBox().click());
  storageFails = new Error("RPC_WS_DEADLINE: storage probe timed out");
  await act(async () => button("Refresh workspace status")!.click());

  const stale = "Couldn’t refresh Workspace storage. Showing last loaded data.";
  expect(container.textContent).toContain(stale);
  expect(container.textContent).toContain(
    "This computer didn’t answer in time. Try again in a moment.",
  );
  expect(container.textContent).not.toContain("RPC_WS_DEADLINE");
  await act(async () => button("Details")!.click());
  expect(document.querySelector("pre")?.textContent).toContain(
    "RPC_WS_DEADLINE: storage probe timed out",
  );

  storageFails = false;
  storageBytes = 1 * GIB;
  await act(async () => button("Retry")!.click());
  expect(container.textContent).not.toContain(stale);
  expect(container.textContent).toContain("1.0 GiB / 10.0 GiB");
  expect(pinBox().getAttribute("aria-checked")).toBe("true");
});

it("keeps exact branch identity distinct when a managed workspace has no session title", async () => {
  inventory = [
    {
      id: "workspace-a",
      path: "/repo-worktrees/wt-a",
      owner: { kind: "session", id: "session-a" },
      branchRef: "refs/heads/bycoda/s/branch-a",
      state: "idle",
      directoryState: "present",
      pinned: false,
    } as ManagedWorkspace,
    {
      id: "workspace-b",
      path: "/repo-worktrees/wt-b",
      owner: { kind: "session", id: "session-b" },
      branchRef: "refs/heads/bycoda/s/branch-b",
      state: "active",
      directoryState: "present",
      pinned: false,
    } as ManagedWorkspace,
  ];
  await act(async () =>
    root.render(
      createElement(WorkspacePolicySettings, {
        cwd: "/repo",
        liveSessions: [{ id: "session-a", title: "Provider settings parity" } as Session],
      }),
    ),
  );
  const rows = [
    ...container.querySelectorAll<HTMLElement>(
      '[role="list"][aria-label="Worktrees"] > [role="listitem"]',
    ),
  ];
  expect(rows[0].textContent).toContain("Provider settings parity");
  expect(rows[1].textContent).toContain("bycoda/s/branch-b");
  const details = rows[0].querySelector("dl")!;
  expect([...details.querySelectorAll("dt")].map((label) => label.textContent)).toEqual([
    "Folder",
    "Branch",
    "Workspace ID",
    "Owner",
  ]);
  expect(details.textContent).toContain("refs/heads/bycoda/s/branch-a");
  expect(details.textContent).toContain("workspace-a");
  expect(details.textContent).toContain("session-a");
});

it("refreshes storage through the single page refresh without losing an unsaved policy draft", async () => {
  await mount();
  await act(async () => pinBox().click());
  expect(container.querySelector('[aria-label="Refresh storage"]')).toBeNull();
  vi.mocked(workspaceRequest).mockClear();
  storageBytes = 3 * GIB;
  await act(async () => button("Refresh workspace status")!.click());
  expect(vi.mocked(workspaceRequest).mock.calls.map(([method]) => method)).toContain(
    "workspaces.storage.status",
  );
  expect(container.textContent).toContain("3.0 GiB / 10.0 GiB");
  expect(pinBox().getAttribute("aria-checked")).toBe("true");
});

it("narrows the roster to Needs attention and keeps the text search", async () => {
  inventory = [
    {
      id: "workspace-a",
      path: "/repo-worktrees/wt-a",
      owner: { kind: "session", id: "session-a" },
      branchRef: "refs/heads/bycoda/s/branch-a",
      state: "idle",
      directoryState: "blocked",
      pinned: false,
    } as ManagedWorkspace,
    {
      id: "workspace-b",
      path: "/repo-worktrees/wt-b",
      owner: { kind: "session", id: "session-b" },
      branchRef: "refs/heads/bycoda/s/branch-b",
      state: "active",
      directoryState: "present",
      pinned: false,
    } as ManagedWorkspace,
  ];
  await mount();
  const rows = () =>
    container.querySelectorAll<HTMLElement>(
      '[role="list"][aria-label="Worktrees"] > [role="listitem"]',
    );
  expect(rows()).toHaveLength(2);
  await chooseSelect(selectTrigger(container, "Filter worktrees"), "Needs attention");
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("bycoda/s/branch-a");
  await chooseSelect(selectTrigger(container, "Filter worktrees"), "Active");
  expect(selectTrigger(container, "Filter worktrees").textContent).toBe("Active");
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("bycoda/s/branch-b");
});

it("leaves workspaces whose directory is already removed out of the roster", async () => {
  inventory = [
    {
      id: "workspace-a",
      path: "/repo-worktrees/wt-a",
      owner: { kind: "session", id: "session-a" },
      branchRef: "refs/heads/bycoda/s/branch-a",
      state: "abandoned",
      directoryState: "removed",
      pinned: false,
    } as ManagedWorkspace,
    {
      id: "workspace-b",
      path: "/repo-worktrees/wt-b",
      owner: { kind: "session", id: "session-b" },
      branchRef: "refs/heads/bycoda/s/branch-b",
      state: "idle",
      directoryState: "present",
      pinned: false,
    } as ManagedWorkspace,
  ];
  await mount();
  const rows = container.querySelectorAll<HTMLElement>(
    '[role="list"][aria-label="Worktrees"] > [role="listitem"]',
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("bycoda/s/branch-b");
  expect(container.textContent).not.toContain("Showing");
});

it("does not let Reset to Host defaults throw away unsaved edits", async () => {
  hostPolicy = policyAt(1, "current", ["host", "project"]);
  await mount();
  const reset = () => button("Reset to bycoda defaults")!;
  const blocked = () => reset().disabled || reset().getAttribute("aria-disabled") === "true";
  expect(blocked()).toBe(false);
  await act(async () => pinBox().click());
  expect(blocked()).toBe(true);
});

it("asks before a reset removes the project's policy", async () => {
  hostPolicy = policyAt(1, "current", ["host", "project"]);
  await mount();
  const resets = () =>
    vi
      .mocked(workspaceRequest)
      .mock.calls.filter(([method]) => method === "projects.workspacePolicy.update");
  await act(async () => button("Reset to bycoda defaults")!.click());
  const answer = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (item) => item.textContent === label,
    )!;
  expect(resets()).toHaveLength(0);
  await act(async () => answer("Reset").click());
  expect(resets()).toHaveLength(1);
});
