// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BranchDeliveryPlan, ManagedWorkspace } from "../model/contracts";
import { getWorkspaceCapabilities, workspaceRequest } from "../model/workspaceClient";
import { WorkspaceReview } from "./WorkspaceReview";
import { WorkspaceDirectoryRemoval } from "./WorkspaceDirectoryRemoval";
import { toast } from "../../../shared/ui/ToastRegion";

vi.mock("../model/workspaceClient", () => ({
  workspaceRequest: vi.fn(),
  getWorkspaceCapabilities: vi.fn(),
  workspaceOperationKey: () => "operation-key",
}));
vi.mock("../../source-control/ui/CommitDiff", () => ({
  CommitDiff: ({ sha }: { sha: string }) => createElement("div", { "data-sha": sha }),
}));
const modalMode = vi.hoisted(() => ({ real: false }));
vi.mock("../../../shared/ui/Modal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/ui/Modal")>();
  return {
    ...actual,
    Modal: (props: React.ComponentProps<typeof actual.Modal>) =>
      modalMode.real
        ? createElement(actual.Modal, props)
        : createElement(
            "div",
            { role: "dialog", "aria-label": props.title },
            props.children,
            props.footer,
          ),
    ModalActions: ({ children }: { children: ReactNode }) =>
      modalMode.real
        ? createElement(actual.ModalActions, null, children)
        : createElement("div", null, children),
  };
});
vi.mock("../../../shared/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/i18n")>();
  const t = (text: string, params?: Record<string, string>) =>
    text.replace(/\{(\w+)\}/g, (_, key: string) => params?.[key] ?? key);
  return { ...actual, t, useT: () => t };
});
const workspace: ManagedWorkspace = {
  id: "owned",
  repositoryId: "repo",
  projectId: "project",
  environmentId: "env",
  owner: { kind: "session", id: "session" },
  path: "/repo-worktrees/wt-owned",
  branchRef: "refs/heads/bycoda/s/change-owned",
  baseRef: "refs/heads/main",
  baseCommit: "a".repeat(40),
  targetBranchRef: "refs/heads/main",
  state: "finished",
  directoryState: "present",
  revision: 7,
  lastActivityAt: 1,
  pinned: false,
};
const plan: BranchDeliveryPlan = {
  token: "sha-bound-plan",
  expiresAt: Date.now() + 60000,
  expiresInMs: 60000,
  workspaceId: "owned",
  expectedRevision: 7,
  sourceBranchRef: workspace.branchRef,
  sourceHead: "b".repeat(40),
  targetBranchRef: "refs/heads/main",
  targetHead: "a".repeat(40),
  targetStatusFingerprint: "dirty-target-fingerprint",
  commits: [],
  changedPaths: ["src/changed.ts"],
  overlappingPaths: [],
  checks: [{ name: "Focused checks", status: "passed" }],
  visualEvidence: [],
  blockers: [],
  action: "merge",
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(workspaceRequest).mockReset();
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.delivery.v1",
    "workspaces.pr-publication.v1",
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
const renderReview = async () => {
  await act(async () => {
    root.render(
      createElement(WorkspaceReview, { workspace, context: { cwd: "/repo" }, onClose: vi.fn() }),
    );
  });
};

it("merges only the reviewed SHA plan and prevents duplicate owner approval", async () => {
  let finish!: () => void;
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.review") return plan as never;
    if (method === "workspaces.delivery.merge")
      return new Promise((resolve) => {
        finish = () => resolve({} as never);
      });
    throw new Error(method);
  });
  await renderReview();
  expect(container.textContent).toContain(plan.sourceHead);
  expect(container.textContent).toContain(plan.targetHead);
  expect(container.textContent).toContain(plan.targetStatusFingerprint);
  await act(async () => {
    button("Merge into main").click();
    button("Merge into main").click();
  });
  const writes = vi
    .mocked(workspaceRequest)
    .mock.calls.filter(([method]) => method === "workspaces.delivery.merge");
  expect(writes).toHaveLength(1);
  expect(writes[0][1]).toEqual({
    workspaceId: "owned",
    expectedRevision: 7,
    idempotencyKey: "operation-key",
    planToken: "sha-bound-plan",
  });
  await act(async () => finish());
  expect(container.textContent).toContain("Merged into main.");
});

it("disables modal close controls and explains disabled footer Close while pending, then re-enables on failure", async () => {
  let failMerge!: (reason: Error) => void;
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.review") return plan as never;
    if (method === "workspaces.delivery.merge")
      return new Promise((_, reject) => {
        failMerge = reject;
      });
    throw new Error(method);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const onClose = vi.fn();
  modalMode.real = true;
  try {
    await act(async () => {
      root.render(
        createElement(WorkspaceReview, { workspace, context: { cwd: "/repo" }, onClose }),
      );
    });
    const headerClose = () =>
      document.querySelector<HTMLButtonElement>('header button[aria-label="Close"]')!;
    const footerClose = () =>
      [...document.querySelectorAll<HTMLButtonElement>("footer button")].find(
        (node) => node.textContent?.trim() === "Close",
      )!;
    const mergeButton = () =>
      [...document.querySelectorAll<HTMLButtonElement>("footer button")].find(
        (node) => node.textContent?.trim() === "Merge into main",
      )!;
    const backdrop = () => document.querySelector<HTMLElement>("[data-modal-layer]")!;

    expect(headerClose().disabled).toBe(false);
    await act(async () => mergeButton().click());

    expect(headerClose().disabled).toBe(true);
    expect(footerClose().getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      headerClose().click();
      backdrop().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => failMerge(new Error("Merge conflict")));
    expect(headerClose().disabled).toBe(false);
    expect(footerClose().getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    modalMode.real = false;
  }
});

it("blocks overlapping target paths and expired approval plans", async () => {
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) =>
      (method === "workspaces.get"
        ? workspace
        : { ...plan, overlappingPaths: ["src/changed.ts"], expiresInMs: 0 }) as never,
  );
  await renderReview();
  expect(button("Merge into main").getAttribute("aria-disabled")).toBe("true");
  expect(container.textContent).toContain("Overlapping target changes");
  expect(container.textContent).toContain("This review expired");
  expect(
    vi
      .mocked(workspaceRequest)
      .mock.calls.some(([method]) => method === "workspaces.delivery.merge"),
  ).toBe(false);
});

it("requires repository and title before preparing a publication", async () => {
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) => (method === "workspaces.get" ? workspace : plan) as never,
  );
  await renderReview();
  await act(async () => button("Create PR").click());
  const review = button("Review publication");
  expect(review.getAttribute("aria-disabled")).toBe("true");
  expect(button("Retry review")).toBeUndefined();
  await act(async () => review.click());
  expect(
    vi
      .mocked(workspaceRequest)
      .mock.calls.filter(([method]) => method === "workspaces.delivery.review"),
  ).toHaveLength(1);
});

it("separates loading, failed capability reads, and confirmed lack of PR publication support", async () => {
  let resolveCaps!: (caps: string[]) => void;
  vi.mocked(getWorkspaceCapabilities).mockReturnValueOnce(
    new Promise<string[]>((resolve) => {
      resolveCaps = resolve;
    }),
  );
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) => (method === "workspaces.get" ? workspace : plan) as never,
  );
  await renderReview();
  expect(button("Create PR").getAttribute("aria-disabled")).toBe("true");
  expect(button("Create PR").getAttribute("aria-description")).toBe(
    "Checking workspace capabilities…",
  );

  await act(async () => resolveCaps(["workspaces.delivery.v1"]));
  expect(button("Create PR").getAttribute("aria-disabled")).toBe("true");
  expect(button("Create PR").getAttribute("aria-description")).toBe(
    "Update bycoda Host to review and deliver workspace changes.",
  );

  vi.mocked(getWorkspaceCapabilities).mockRejectedValueOnce(new Error("RPC offline"));
  await act(async () => {
    root.render(
      createElement(WorkspaceReview, {
        workspace,
        context: { cwd: "/repo-2" },
        onClose: vi.fn(),
      }),
    );
  });
  expect(button("Create PR").getAttribute("aria-disabled")).toBe("true");
  expect(button("Create PR").getAttribute("aria-description")).toBe(
    "Couldn’t check workspace capabilities",
  );
});

it("clears the selected commit diff on review refresh", async () => {
  const reviewedCommit = "c".repeat(40);
  const review = vi
    .fn()
    .mockResolvedValueOnce({ ...plan, commits: [reviewedCommit] })
    .mockResolvedValueOnce({ ...plan, token: "new-plan", commits: [reviewedCommit] });
  vi.mocked(workspaceRequest).mockImplementation(
    async (method) => (method === "workspaces.get" ? workspace : await review()) as never,
  );
  await renderReview();
  await act(async () => button("ccccccc").click());
  expect(container.querySelector(`[data-sha="${reviewedCommit}"]`)).not.toBeNull();
  await act(async () => button("Refresh review").click());
  expect(container.querySelector(`[data-sha="${reviewedCommit}"]`)).toBeNull();
});

it("reports a confirmed merge even when the workspace refresh fails and retries only the read", async () => {
  const getWorkspace = vi
    .fn()
    .mockResolvedValueOnce(workspace)
    .mockRejectedValueOnce(new Error("Read failed after merge"))
    .mockResolvedValueOnce(workspace);
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return getWorkspace();
    if (method === "workspaces.delivery.review") return plan as never;
    if (method === "workspaces.delivery.merge") return {} as never;
    throw new Error(method);
  });
  await renderReview();
  await act(async () => button("Merge into main").click());
  expect(container.textContent).toContain("Merged into main.");
  expect(container.textContent).toContain("Couldn’t refresh workspace status");
  expect(container.textContent).not.toContain("Couldn’t merge workspace changes");
  await act(async () => button("Refresh workspace status").click());
  expect(container.textContent).not.toContain("Couldn’t refresh workspace status");
  expect(getWorkspace).toHaveBeenCalledTimes(3);
  expect(
    vi
      .mocked(workspaceRequest)
      .mock.calls.filter(([method]) => method === "workspaces.delivery.merge"),
  ).toHaveLength(1);
});

it("shows localized timeout guidance before disclosing raw diagnostics on merge and refresh failures", async () => {
  const getWorkspace = vi
    .fn()
    .mockResolvedValueOnce(workspace)
    .mockRejectedValueOnce(new Error("RPC_WS_DEADLINE: refresh timed out"))
    .mockResolvedValueOnce(workspace);
  const merge = vi
    .fn()
    .mockRejectedValueOnce(new Error("RPC_WS_DEADLINE: merge timed out"))
    .mockResolvedValueOnce({});
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return getWorkspace();
    if (method === "workspaces.delivery.review") return plan as never;
    if (method === "workspaces.delivery.merge") return merge() as never;
    throw new Error(method);
  });
  await renderReview();
  await act(async () => button("Merge into main").click());

  expect(container.textContent).toContain("Couldn’t merge workspace changes");
  expect(container.textContent).toContain(
    "This computer didn’t answer in time. Try again in a moment.",
  );
  expect(container.textContent).not.toContain("RPC_WS_DEADLINE");
  await act(async () => button("Details").click());
  expect(document.querySelector("pre")?.textContent).toContain("RPC_WS_DEADLINE: merge timed out");

  // Re-review and merge so the post-merge refresh times out instead.
  getWorkspace.mockReset();
  getWorkspace
    .mockResolvedValueOnce(workspace)
    .mockRejectedValueOnce(new Error("RPC_WS_DEADLINE: refresh timed out"))
    .mockResolvedValueOnce(workspace);
  await act(async () => button("Retry review").click());
  await act(async () => button("Merge into main").click());

  expect(container.textContent).toContain("Merged into main.");
  expect(container.textContent).toContain("Couldn’t refresh workspace status");
  expect(container.textContent).toContain(
    "This computer didn’t answer in time. Try again in a moment.",
  );
  expect(container.textContent).not.toContain("RPC_WS_DEADLINE");
  await act(async () => button("Details").click());
  expect(document.querySelector("pre")?.textContent).toContain(
    "RPC_WS_DEADLINE: refresh timed out",
  );

  await act(async () => button("Refresh workspace status").click());
  expect(container.textContent).not.toContain("Couldn’t refresh workspace status");
  expect(merge).toHaveBeenCalledTimes(2);
});

const cleanupPlan = (blockers: string[] = []) => ({
  token: "cleanup-plan",
  expiresAt: Date.now() + 60000,
  workspaceId: "owned",
  expectedRevision: 7,
  path: workspace.path,
  branchRef: workspace.branchRef,
  head: plan.sourceHead,
  statusFingerprint: "clean",
  dirty: false,
  preservationRequired: false,
  blockers,
  links: [],
});

it("closes on confirmation and settles an uncertain background removal from Host status", async () => {
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.cleanup.plan") return cleanupPlan() as never;
    if (method === "workspaces.cleanup.apply") throw new Error("Lost connection");
    if (method === "workspaces.cleanup.status")
      return { workspace: { ...workspace, directoryState: "removed" }, operations: [] } as never;
    throw new Error(method);
  });
  const close = vi.fn();
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(WorkspaceDirectoryRemoval, {
        workspace,
        context: { cwd: "/repo" },
        onClose: close,
        onWorkspaceChange: change,
      }),
    ),
  );
  await act(async () => button("Delete directory").click());
  expect(close).toHaveBeenCalledOnce();
  expect(change).toHaveBeenLastCalledWith({ ...workspace, directoryState: "removed" });
  expect(
    vi
      .mocked(workspaceRequest)
      .mock.calls.filter(([method]) => method === "workspaces.cleanup.apply"),
  ).toHaveLength(1);
});

it("deletes before a slow preview finishes and reuses that preview in the background", async () => {
  let finishPlan!: (plan: ReturnType<typeof cleanupPlan>) => void;
  const calls: string[] = [];
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    calls.push(method);
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.cleanup.plan")
      return new Promise((resolve) => {
        finishPlan = resolve;
      }) as never;
    if (method === "workspaces.cleanup.apply") return {} as never;
    if (method === "workspaces.cleanup.status")
      return { workspace: { ...workspace, directoryState: "removed" }, operations: [] } as never;
    throw new Error(method);
  });
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(WorkspaceDirectoryRemoval, {
        workspace,
        context: { cwd: "/repo" },
        onClose: close,
      }),
    ),
  );
  // The owner is not held behind the Host's directory scan.
  expect(button("Delete directory").disabled).toBe(false);
  await act(async () => button("Delete directory").click());
  expect(close).toHaveBeenCalledOnce();
  await act(async () => finishPlan(cleanupPlan()));
  expect(calls).toEqual([
    "workspaces.get",
    "workspaces.cleanup.plan",
    "workspaces.cleanup.apply",
    "workspaces.cleanup.status",
  ]);
});

it("closes a stale active record before retiring its missing folder", async () => {
  const calls: string[] = [];
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    calls.push(method);
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.close") return { ...workspace, state: "abandoned" } as never;
    if (method === "workspaces.cleanup.plan") return cleanupPlan() as never;
    if (method === "workspaces.cleanup.apply") return {} as never;
    if (method === "workspaces.cleanup.status")
      return { workspace: { ...workspace, directoryState: "removed" }, operations: [] } as never;
    throw new Error(method);
  });
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(WorkspaceDirectoryRemoval, {
        workspace,
        context: { cwd: "/repo" },
        closeFirst: true,
        missing: true,
        onClose: close,
      }),
    ),
  );
  // Nothing is previewed or closed until the owner confirms.
  expect(calls).toEqual([]);
  await act(async () => button("Remove record").click());
  expect(calls).toEqual([
    "workspaces.get",
    "workspaces.close",
    "workspaces.cleanup.plan",
    "workspaces.cleanup.apply",
    "workspaces.cleanup.status",
  ]);
  expect(close).toHaveBeenCalledOnce();
});

it("skips filesystem cleanup when closing already retired the missing record", async () => {
  const retired = { ...workspace, state: "abandoned", directoryState: "removed" };
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.close") return retired as never;
    throw new Error(method);
  });
  const close = vi.fn();
  const changed = vi.fn();
  await act(async () =>
    root.render(
      createElement(WorkspaceDirectoryRemoval, {
        workspace,
        context: { cwd: "/repo" },
        closeFirst: true,
        missing: true,
        onClose: close,
        onWorkspaceChange: changed,
      }),
    ),
  );
  await act(async () => button("Remove record").click());
  expect(close).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledWith(retired);
  expect(vi.mocked(workspaceRequest).mock.calls.map(([method]) => method)).toEqual([
    "workspaces.get",
    "workspaces.close",
  ]);
});

it("closes the dialog at once and reports a blocker left after closing in the background", async () => {
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.close") return { ...workspace, state: "abandoned" } as never;
    if (method === "workspaces.cleanup.plan")
      return cleanupPlan(["Workspace is still in use."]) as never;
    throw new Error(method);
  });
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(WorkspaceDirectoryRemoval, {
        workspace,
        context: { cwd: "/repo" },
        closeFirst: true,
        missing: true,
        onClose: close,
      }),
    ),
  );
  const show = vi.spyOn(toast, "show");
  await act(async () => button("Remove record").click());
  expect(close).toHaveBeenCalledOnce();
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tone: "danger",
      extra: expect.objectContaining({
        props: expect.objectContaining({ detail: "Workspace is still in use." }),
      }),
    }),
  );
  expect(vi.mocked(workspaceRequest).mock.calls.map(([method]) => method)).not.toContain(
    "workspaces.cleanup.apply",
  );
});

it("keeps the PR draft and reconciles an uncertain publication with the original operation after reopening", async () => {
  const publication = {
    repository: "owner/repo",
    remote: "origin",
    baseBranchRef: "refs/heads/main",
    headBranchRef: workspace.branchRef,
    title: "Reviewed change",
    body: "Keep this draft",
  };
  localStorage.setItem("bycoda.workspace-publication.draft.env.owned", JSON.stringify(publication));
  let failed = false;
  vi.mocked(workspaceRequest).mockImplementation(async (method, params) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.review")
      return (
        "action" in params && params.action === "publish"
          ? { ...plan, action: "publish", publication }
          : plan
      ) as never;
    if (method === "workspaces.delivery.publish") {
      if (!failed) {
        failed = true;
        throw new Error("Unknown publication outcome");
      }
      return {
        status: "complete",
        operationId: "publication",
        workspaceId: workspace.id,
        push: { remote: "origin", sourceHead: plan.sourceHead },
        pullRequest: { number: 42, url: "https://example.test/42" },
      } as never;
    }
    throw new Error(method);
  });
  await renderReview();
  await act(async () => button("Create PR").click());
  expect(
    container.querySelector<HTMLInputElement>('input[value="Reviewed change"]'),
  ).not.toBeNull();
  await act(async () => button("Review publication").click());
  await act(async () => button("Push branch and create PR").click());
  expect(container.textContent).toContain("Couldn’t confirm pull request creation");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(),
  );
  expect(document.querySelector("pre")?.textContent).toContain("Unknown publication outcome");
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderReview();
  expect(button("Check publication status")).toBeDefined();
  expect(button("Start over")).toBeUndefined();
  await act(async () => button("Check publication status").click());
  const writes = vi
    .mocked(workspaceRequest)
    .mock.calls.filter(([method]) => method === "workspaces.delivery.publish");
  expect(writes).toHaveLength(2);
  expect(writes[0][1]).toEqual(writes[1][1]);
  expect(container.textContent).toContain("Pull request created.");
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).toBeNull();
});

it("clears a pre-operation review-again rejection so the owner can edit, re-review, or return to merge", async () => {
  const publication = {
    repository: "owner/repo",
    remote: "origin",
    baseBranchRef: "refs/heads/main",
    headBranchRef: workspace.branchRef,
    title: "Stale review",
    body: "Keep draft body",
  };
  localStorage.setItem("bycoda.workspace-publication.draft.env.owned", JSON.stringify(publication));
  vi.mocked(workspaceRequest).mockImplementation(async (method, params) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.review")
      return (
        "action" in params && params.action === "publish"
          ? { ...plan, action: "publish", publication }
          : plan
      ) as never;
    if (method === "workspaces.delivery.publish")
      throw new Error("Host rejected request: Source state changed; review again");
    throw new Error(method);
  });
  await renderReview();
  await act(async () => button("Create PR").click());
  await act(async () => button("Review publication").click());
  await act(async () => button("Push branch and create PR").click());

  expect(container.textContent).toContain("Couldn’t confirm pull request creation");
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).toBeNull();
  expect(button("Check publication status")).toBeUndefined();
  expect(button("Review publication")).toBeDefined();
  expect(button("Back to review")).toBeDefined();
  const repoInput = container.querySelector<HTMLInputElement>('input[value="owner/repo"]')!;
  expect(repoInput.disabled).toBe(false);

  // Returning to merge review works immediately.
  await act(async () => button("Back to review").click());
  expect(button("Merge into main")).toBeDefined();
});

it("clears a stored attempt when Check publication status receives an expired review-again rejection", async () => {
  const publication = {
    repository: "owner/repo",
    remote: "origin",
    baseBranchRef: "refs/heads/main",
    headBranchRef: workspace.branchRef,
    title: "Expired attempt",
    body: "",
  };
  localStorage.setItem("bycoda.workspace-publication.draft.env.owned", JSON.stringify(publication));
  localStorage.setItem(
    "bycoda.workspace-publication.attempt.env.owned",
    JSON.stringify({ plan: { ...plan, action: "publish", publication }, key: "lost-key" }),
  );
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.publish")
      throw new Error("RPC_WS_REMOTE: Delivery approval expired or changed; review again");
    throw new Error(method);
  });
  await renderReview();
  expect(button("Check publication status")).toBeDefined();
  await act(async () => button("Check publication status").click());

  expect(container.textContent).toContain("Couldn’t check publication status");
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).toBeNull();
  expect(button("Check publication status")).toBeUndefined();
  expect(button("Review publication")).toBeDefined();
  expect(button("Back to review")).toBeDefined();
  expect(container.querySelector<HTMLInputElement>('input[value="owner/repo"]')!.disabled).toBe(
    false,
  );
});

it("offers Start over alongside Check publication status for a blocked receipt and settles via Host abandon", async () => {
  const publication = {
    repository: "owner/typo",
    remote: "origin",
    baseBranchRef: "refs/heads/main",
    headBranchRef: workspace.branchRef,
    title: "Blocked PR",
    body: "Preserve my description",
  };
  localStorage.setItem("bycoda.workspace-publication.draft.env.owned", JSON.stringify(publication));
  vi.mocked(workspaceRequest).mockImplementation(async (method, params) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.review")
      return (
        "action" in params && params.action === "publish"
          ? { ...plan, action: "publish", publication }
          : plan
      ) as never;
    if (method === "workspaces.delivery.publish")
      return {
        status: "blocked",
        operationId: "blocked-op",
        workspaceId: workspace.id,
        push: {
          remote: "origin",
          sourceHead: plan.sourceHead,
          branchRef: workspace.branchRef,
          pushedAt: 1,
        },
      } as never;
    if (method === "workspaces.delivery.publish.abandon")
      return {
        status: "abandoned",
        operationId: "blocked-op",
        workspaceId: workspace.id,
        push: {
          remote: "origin",
          sourceHead: plan.sourceHead,
          branchRef: workspace.branchRef,
          pushedAt: 1,
        },
      } as never;
    throw new Error(method);
  });
  await renderReview();
  await act(async () => button("Create PR").click());
  await act(async () => button("Review publication").click());
  await act(async () => button("Push branch and create PR").click());

  expect(container.textContent).toContain("Publication is incomplete.");
  expect(button("Check publication status")).toBeDefined();
  expect(button("Start over")).toBeDefined();
  expect(container.querySelector<HTMLInputElement>('input[value="owner/typo"]')!.disabled).toBe(
    true,
  );

  await act(async () => button("Start over").click());

  const abandons = vi
    .mocked(workspaceRequest)
    .mock.calls.filter(([method]) => method === "workspaces.delivery.publish.abandon");
  expect(abandons).toHaveLength(1);
  expect(abandons[0][1]).toEqual({
    workspaceId: "owned",
    expectedRevision: 7,
    idempotencyKey: "operation-key",
    planToken: "sha-bound-plan",
  });
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).toBeNull();
  expect(button("Check publication status")).toBeUndefined();
  expect(button("Start over")).toBeUndefined();
  expect(button("Review publication")).toBeDefined();
  expect(button("Back to review")).toBeDefined();
  expect(container.querySelector<HTMLInputElement>('input[value="owner/typo"]')!.disabled).toBe(
    false,
  );
});

it("reveals Start over after Check publication status fails with a non-transient Host error on reopen", async () => {
  const publication = {
    repository: "owner/typo",
    remote: "origin",
    baseBranchRef: "refs/heads/main",
    headBranchRef: workspace.branchRef,
    title: "Mistyped repo",
    body: "",
  };
  localStorage.setItem("bycoda.workspace-publication.draft.env.owned", JSON.stringify(publication));
  localStorage.setItem(
    "bycoda.workspace-publication.attempt.env.owned",
    JSON.stringify({ plan: { ...plan, action: "publish", publication }, key: "blocked-key" }),
  );
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.publish")
      throw new Error("Host rejected request: Could not resolve to a Repository");
    if (method === "workspaces.delivery.publish.abandon")
      return {
        status: "abandoned",
        operationId: "blocked-op",
        workspaceId: workspace.id,
      } as never;
    throw new Error(method);
  });
  await renderReview();
  expect(button("Check publication status")).toBeDefined();
  expect(button("Start over")).toBeUndefined();

  await act(async () => button("Check publication status").click());
  expect(container.textContent).toContain("Couldn’t check publication status");
  expect(button("Start over")).toBeDefined();
  // Stored attempt stays intact until the owner explicitly chooses Start over.
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).not.toBeNull();

  await act(async () => button("Start over").click());
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).toBeNull();
  expect(button("Review publication")).toBeDefined();
  expect(button("Back to review")).toBeDefined();
});

it("reports the completed PR if Start over discovers the Host already completed publication", async () => {
  const publication = {
    repository: "owner/repo",
    remote: "origin",
    baseBranchRef: "refs/heads/main",
    headBranchRef: workspace.branchRef,
    title: "Already completed",
    body: "",
  };
  localStorage.setItem("bycoda.workspace-publication.draft.env.owned", JSON.stringify(publication));
  vi.mocked(workspaceRequest).mockImplementation(async (method, params) => {
    if (method === "workspaces.get") return workspace as never;
    if (method === "workspaces.delivery.review")
      return (
        "action" in params && params.action === "publish"
          ? { ...plan, action: "publish", publication }
          : plan
      ) as never;
    if (method === "workspaces.delivery.publish")
      return {
        status: "blocked",
        operationId: "op-1",
        workspaceId: workspace.id,
      } as never;
    if (method === "workspaces.delivery.publish.abandon")
      return {
        status: "complete",
        operationId: "op-1",
        workspaceId: workspace.id,
        pullRequest: {
          repository: "owner/repo",
          number: 99,
          url: "https://example.test/99",
          sourceHead: plan.sourceHead,
          createdAt: 1,
        },
      } as never;
    throw new Error(method);
  });
  await renderReview();
  await act(async () => button("Create PR").click());
  await act(async () => button("Review publication").click());
  await act(async () => button("Push branch and create PR").click());
  await act(async () => button("Start over").click());

  expect(container.textContent).toContain("Pull request created.");
  expect(container.textContent).toContain("#99");
  expect(localStorage.getItem("bycoda.workspace-publication.attempt.env.owned")).toBeNull();
});
