// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useLockSnapshot } from "../../group-lock/public/useGroupLock";

const unlocked = { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() };
vi.mock("../../group-lock/public/useGroupLock", async (original) => ({
  ...(await original<typeof import("../../group-lock/public/useGroupLock")>()),
  useLockSnapshot: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(useLockSnapshot).mockReturnValue(unlocked);
});

vi.mock("../../workspaces/model/workspaceClient", async (original) => ({
  ...(await original<typeof import("../../workspaces/model/workspaceClient")>()),
  resolveWorkspaceContext: async (cwd: string) => ({
    cwd,
    projectId: "unmanaged-fixture",
    environmentId: "fixture-env",
    machineId: "fixture-machine",
  }),
  getWorkspaceCapabilities: vi.fn(),
  workspaceRequest: vi.fn(),
}));

vi.mock("../model/worktrees", async (original) => ({
  ...(await original<typeof import("../model/worktrees")>()),
  listWorktrees: vi.fn(),
  createWorktree: vi.fn(),
  checkWorktreeRemoval: vi.fn(),
}));
vi.mock("../model/remoteWorktrees", async (original) => ({
  ...(await original<typeof import("../model/remoteWorktrees")>()),
  reviewRemoteWorktreeRemoval: vi.fn(),
}));
vi.mock("../../connections/public/remoteCapabilities", async (original) => {
  const actual = await original<typeof import("../../connections/public/remoteCapabilities")>();
  return { ...actual, useRemoteSupports: vi.fn(actual.useRemoteSupports) };
});
vi.mock("../hooks/useProjectBranches", () => ({
  useProjectBranchesState: vi.fn(() => ({
    branches: {
      current: "main",
      detached: false,
      branches: [{ name: "main", remote: null, current: true }],
    },
    settled: true,
    unreachable: false,
  })),
}));
vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/fs")>()),
  subscribeGitChanged: (listener: () => void) => {
    window.addEventListener("test-git-changed", listener);
    return () => window.removeEventListener("test-git-changed", listener);
  },
  gitCheckout: vi.fn(),
  gitCommit: vi.fn(),
  gitCreateBranch: vi.fn(),
  gitStageAll: vi.fn(),
  gitStash: vi.fn(),
  isCheckoutBlockedByChanges: () => false,
  notifyGitChanged: () => window.dispatchEvent(new Event("test-git-changed")),
  revealPath: vi.fn(),
}));

import {
  assertWorktreeFilesClosed,
  checkWorktreeRemoval,
  createWorktree,
  listWorktrees,
  namedWorktreeBranch,
  temporaryWorktreeBranchName,
  type Worktree,
  type Worktrees,
} from "../model/worktrees";
import { newFileTab, newTerminalFile } from "../../workspace/model/layout";
import { gitCheckout, notifyGitChanged, revealPath } from "../../../platform/tauri/fs";
import { useProjectBranchesState } from "../hooks/useProjectBranches";
import { WorktreePicker } from "./WorktreePicker";
import { WORKSPACE_MODE_SHORTCUT, WorkspacePicker } from "../../workspace/ui/WorkspacePicker";
import { CreateWorktreeDialog } from "./CreateWorktreeDialog";
import { FolderTree, GitBranch } from "../../../shared/ui/icons";
import { DeleteWorktreeDialog } from "./DeleteWorktreeDialog";
import { DeleteSessionDialog } from "../../sessions/ui/DeleteSessionDialog";
import { setConnectionErrorGate } from "../../../shared/ui/connectionErrorGate";
import { WorktreesPage } from "./WorktreesPage";
import { getWorkspaceCapabilities, workspaceRequest } from "../../workspaces/model/workspaceClient";
import {
  reviewRemoteWorktreeRemoval,
  type RemoteWorktreeRemovalReview,
} from "../model/remoteWorktrees";
import { useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { tooltipText } from "../../../shared/ui/testing/tooltipText.test-support";

// Deletion is an inline row action; a reasoned disabled state stays focusable (aria-disabled).
function worktreeDelete(scope: ParentNode, selector: string): HTMLButtonElement | null {
  return scope.querySelector<HTMLButtonElement>(selector);
}
const unavailable = (button: HTMLButtonElement | null) =>
  !!button && (button.disabled || button.getAttribute("aria-disabled") === "true");

let container: HTMLDivElement;
let root: Root;
const tree: Worktree = {
  path: "/repo-worktrees/feature",
  branch: "feature",
  head: "abc",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: true,
  unpushed: 2,
  sessionIds: [],
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([]);
  vi.mocked(checkWorktreeRemoval).mockResolvedValue(undefined);
  vi.mocked(useProjectBranchesState).mockReturnValue({
    branches: {
      current: "main",
      detached: false,
      branches: [{ name: "main", remote: null, current: true }],
    },
    settled: true,
    unreachable: false,
  });
  vi.mocked(listWorktrees).mockResolvedValue({
    worktrees: [{ ...tree, path: "/repo", branch: "main", isMain: true }, tree],
    defaultRoot: "/repo-worktrees",
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === text,
  )!;

/** Visible text of the highlighted working copy option: branch and detail (the path is its hint). */
function highlightedPath(): string | null {
  const option = document.querySelector<HTMLElement>('[data-active][role="option"]');
  return option?.textContent ?? null;
}

it("keeps worktree deletion locked until completion and allows retry after failure", async () => {
  let rejectRemoval!: (reason: Error) => void;
  const onRemove = vi.fn(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectRemoval = reject;
      }),
  );
  const onDeleted = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      createElement(DeleteWorktreeDialog, {
        cwd: "/repo",
        tree,
        onRemove,
        onDeleted,
        onClose,
      }),
    ),
  );
  await act(async () => button("Delete worktree").click());
  expect(onRemove).toHaveBeenCalledExactlyOnceWith("/repo", tree.path, true, false);
  expect(button("Delete worktree").getAttribute("aria-disabled")).toBe("true");
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => rejectRemoval(new Error("Removal failed")));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Removal failed");
  expect(button("Delete worktree").getAttribute("aria-disabled")).toBeNull();
  expect(onDeleted).not.toHaveBeenCalled();
  onRemove.mockImplementationOnce(async () => {});
  await act(async () => button("Delete worktree").click());
  expect(onDeleted).toHaveBeenCalledOnce();
});

it("offers branch deletion unchecked by default and disables it for unpushed commits", async () => {
  const onRemove = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(DeleteWorktreeDialog, {
        cwd: "/repo",
        tree,
        onRemove,
        onDeleted: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.checked).toBe(false);
  expect(box.disabled).toBe(true);
  expect(document.body.textContent).toContain("Also delete branch feature");
  expect(document.body.textContent).toContain("It has unpushed commits.");
  await act(async () => button("Delete worktree").click());
  expect(onRemove).toHaveBeenCalledExactlyOnceWith("/repo", tree.path, true, false);
});

it("passes deleteBranch when the checkbox is checked on a pushed branch", async () => {
  const onRemove = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(DeleteWorktreeDialog, {
        cwd: "/repo",
        tree: { ...tree, unpushed: 0 },
        onRemove,
        onDeleted: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.disabled).toBe(false);
  await act(async () => box.click());
  expect(box.checked).toBe(true);
  await act(async () => button("Delete worktree").click());
  expect(onRemove).toHaveBeenCalledExactlyOnceWith("/repo", tree.path, true, false, true);
});

it("keeps worktree creation pending until its async completion callback settles", async () => {
  let finish!: () => void;
  const onCreated = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(createWorktree).mockResolvedValueOnce(tree);
  await act(async () =>
    root.render(
      createElement(CreateWorktreeDialog, {
        cwd: "/repo",
        baseCwd: "/repo",
        onCreated,
        onCancel: vi.fn(),
      }),
    ),
  );
  await act(async () =>
    type(
      document.querySelector<HTMLInputElement>('input[aria-label="New branch name"]')!,
      "feature",
    ),
  );
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(createWorktree).toHaveBeenCalledWith("/repo", "feature", "HEAD", false);
  expect(onCreated).toHaveBeenCalledWith(tree);
  expect(button("Create").getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish());
  expect(button("Create").getAttribute("aria-disabled")).toBeNull();
});

it("shows actionable remote failure before expansion in CreateWorktreeDialog without repeating details or duplicating central outages", async () => {
  vi.mocked(createWorktree).mockRejectedValue(
    new Error("Host rejected request: [RPC_TIMEOUT] Host did not answer within 15 s"),
  );
  await act(async () =>
    root.render(
      createElement(CreateWorktreeDialog, {
        cwd: "/repo",
        baseCwd: "/repo",
        onCreated: vi.fn(),
        onCancel: vi.fn(),
      }),
    ),
  );
  await act(async () =>
    type(
      document.querySelector<HTMLInputElement>('input[aria-label="New branch name"]')!,
      "feature",
    ),
  );
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  const alert = document.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Couldn’t create worktree");
  expect(alert.textContent).toContain("This computer didn’t answer in time.");
  expect(alert.textContent).not.toContain("[RPC_TIMEOUT]");

  // Centrally reported connection outage suppresses the duplicate inline error.
  await act(async () =>
    setConnectionErrorGate((err) => typeof err === "string" && err.includes("RPC_TIMEOUT")),
  );
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await act(async () => setConnectionErrorGate(null));
});

const type = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

function deferred() {
  let resolve!: (data: Worktrees) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Worktrees>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const result = (branch = "feature"): Worktrees => ({
  worktrees: [{ ...tree, branch }],
  defaultRoot: "/repo-worktrees",
});

it("builds temporary and generated worktree branch names", () => {
  expect(temporaryWorktreeBranchName("12345678-90ab-cdef-1234-567890abcdef")).toBe("by/12345678");
  expect(namedWorktreeBranch("feature/faster-worktrees")).toBe("by/feature/faster-worktrees");
  expect(namedWorktreeBranch("bycoda/already-prefixed")).toBe("by/already-prefixed");
  expect(namedWorktreeBranch("mc/already-short")).toBe("by/already-short");
  expect(namedWorktreeBranch("  ")).toBeNull();
});

it("selects a draft workspace without opening the creation dialog", async () => {
  const onModeChange = vi.fn();
  const onOpenSettings = vi.fn();
  await act(async () =>
    root.render(
      createElement(WorkspacePicker, {
        cwd: "/repo",
        mode: "current",
        onModeChange,
        onBaseChange: vi.fn(),
        onOpenSettings,
      }),
    ),
  );

  await act(async () => button("Current checkout").click());
  // Mode rows carry a one-line description after the title.
  const newWorktree = [...document.querySelectorAll<HTMLElement>('[role="option"], button')].find(
    (node) => node.textContent?.startsWith("New worktree"),
  )!;
  await act(async () => newWorktree.click());

  expect(onModeChange).toHaveBeenCalledWith("worktree", "main");
  expect(document.querySelector('[aria-label="Create worktree"]')).toBeNull();
  expect(await tooltipText(button("Current checkout"))).toBe(
    `Workspace${WORKSPACE_MODE_SHORTCUT.replaceAll("+", "")}`,
  );
  await act(async () => button("Current checkout").click());
  const settings = document.querySelector<HTMLButtonElement>(
    '[aria-label="Open worktree settings"]',
  )!;
  expect(settings.textContent).toContain("Worktree settings");
  await act(async () => settings.click());
  expect(onOpenSettings).toHaveBeenCalledOnce();
  expect(document.querySelector('[aria-label="Open worktree settings"]')).toBeNull();
  expect(document.querySelector('[aria-label="Workspace"]')).toBeNull();
});

it("selects an existing worktree from the draft workspace menu", async () => {
  const onModeChange = vi.fn();
  const onSelectWorktree = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(WorkspacePicker, {
        cwd: "/existing-worktree-picker",
        mode: "current",
        onModeChange,
        onBaseChange: vi.fn(),
        onSelectWorktree,
      }),
    ),
  );

  await act(async () => button("Current checkout").click());
  const existingWorktree = button("Existing worktree…");
  expect(existingWorktree).not.toBeNull();
  await act(async () => existingWorktree.click());

  expect(document.querySelector('[aria-label="Existing worktrees"]')).not.toBeNull();
  // The row is a role="option", so only aria-controls links it to the open flyout.
  expect(existingWorktree.getAttribute("aria-controls")).toBe(
    document.querySelector('[aria-label="Existing worktrees"][role="listbox"]')?.id,
  );
  expect(listWorktrees).toHaveBeenCalledWith("/existing-worktree-picker", {
    background: false,
    light: true,
  });
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) =>
    item.textContent?.includes(tree.path),
  )!;
  expect(option.textContent).toContain("feature");
  expect(option.textContent).toContain(tree.path);
  await act(async () => option.click());

  expect(onSelectWorktree).toHaveBeenCalledWith(tree);
  expect(onModeChange).not.toHaveBeenCalled();
  expect(gitCheckout).not.toHaveBeenCalled();
});

it("keeps the selected worktree base visible beside the workspace mode", async () => {
  const onBaseChange = vi.fn();
  vi.mocked(useProjectBranchesState).mockReturnValue({
    branches: {
      current: "main",
      detached: false,
      branches: [
        { name: "main", remote: null, current: true },
        { name: "release", remote: null, current: false },
      ],
    },
    settled: true,
    unreachable: false,
  });
  await act(async () =>
    root.render(
      createElement(WorkspacePicker, {
        cwd: "/repo",
        mode: "worktree",
        base: "main",
        onModeChange: vi.fn(),
        onBaseChange,
      }),
    ),
  );

  const base = container.querySelector<HTMLButtonElement>(
    '[aria-label="Create worktree from main"]',
  )!;
  expect(base.textContent).toContain("From main");
  await act(async () => base.click());
  await act(async () => button("release").click());

  expect(onBaseChange).toHaveBeenCalledWith("release");
});

it("keeps the settings rows mounted through focus refreshes and failures", async () => {
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/settings-refresh",
        onRemove: vi.fn(),
      }),
    ),
  );
  const reveal = container.querySelector('[aria-label="Reveal feature"]');
  expect(reveal).not.toBeNull();
  const request = deferred();
  vi.mocked(listWorktrees).mockReturnValue(request.promise);
  const before = vi.mocked(listWorktrees).mock.calls.length;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(listWorktrees).toHaveBeenCalledTimes(before + 1);
  expect(container.querySelector('[aria-label="Reveal feature"]')).toBe(reveal);
  expect(container.textContent).not.toContain("Loading worktrees");
  expect(button("Create worktree").disabled).toBe(false);
  await act(async () => request.reject(new Error("Git unavailable")));
  expect(container.querySelector('[aria-label="Reveal feature"]')).toBe(reveal);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn’t refresh Worktrees. Showing last loaded data.",
  );
  expect(container.textContent).toContain("Deletion is unavailable until Refresh succeeds.");
  expect(unavailable(worktreeDelete(container, '[aria-label="Delete feature"]'))).toBe(true);
  vi.mocked(listWorktrees).mockResolvedValue(result("updated"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(container.querySelector('[aria-label="Reveal updated"]')).not.toBeNull();
});

it("reopens the picker with cached rows while revalidating", async () => {
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/picker-cache",
        executionCwd: "/picker-cache",
        onSelect: vi.fn(),
      }),
    ),
  );
  const trigger = container.querySelector<HTMLButtonElement>("button")!;
  const request = deferred();
  vi.mocked(listWorktrees).mockReturnValue(request.promise);
  await act(async () => trigger.click());
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
  expect(document.body.textContent).not.toContain("Loading worktrees");
  await act(async () => trigger.click());
  await act(async () => trigger.click());
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
  expect(document.body.textContent).not.toContain("Loading worktrees");
  await act(async () => request.resolve(result("updated")));
  expect(document.querySelector('[role="option"]')?.textContent).toContain("updated");
});

it.each(["/repo", tree.path])(
  "highlights the current working copy %s each time the picker opens",
  async (executionCwd) => {
    const onSelect = vi.fn(async () => {});
    await act(async () =>
      root.render(createElement(WorktreePicker, { cwd: "/repo", executionCwd, onSelect })),
    );
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    await act(async () => trigger.click());
    const selected = document.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')!;
    const other = document.querySelector<HTMLElement>('[role="option"][aria-selected="false"]')!;
    expect(selected.textContent).toContain(executionCwd === "/repo" ? "main" : "feature");
    expect(selected.hasAttribute("data-active")).toBe(true);
    expect(other.hasAttribute("data-active")).toBe(false);
    await act(async () =>
      other.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 12,
          clientY: 34,
        }),
      ),
    );
    expect(other.hasAttribute("data-active")).toBe(true);
    await act(async () => trigger.click());
    await act(async () => trigger.click());
    expect(
      document.querySelector('[role="option"][aria-selected="true"]')?.hasAttribute("data-active"),
    ).toBe(true);
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search worktrees"]')!;
    await act(async () =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: executionCwd }));
  },
);

it("highlights the current worktree after a cold load and keeps navigation through refreshes", async () => {
  const request = deferred();
  vi.mocked(listWorktrees).mockReturnValue(request.promise);
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/cold-highlight",
        executionCwd: tree.path,
        onSelect: vi.fn(),
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(document.querySelector('[role="option"]')).toBeNull();
  const main = {
    ...tree,
    path: "/cold-highlight",
    branch: "main",
    isMain: true,
  };
  await act(async () => request.resolve({ ...result(), worktrees: [main, tree] }));
  expect(
    document.querySelector('[role="option"][aria-selected="true"]')?.hasAttribute("data-active"),
  ).toBe(true);
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search worktrees"]')!;
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
  );
  expect(highlightedPath()).toContain("main");
  vi.mocked(listWorktrees).mockResolvedValue({
    ...result(),
    worktrees: [tree, main],
  });
  await act(async () => notifyGitChanged());
  expect(highlightedPath()).toContain("main");
});

it("highlights search results and restores the current worktree when search is cleared", async () => {
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/repo",
        executionCwd: tree.path,
        onSelect: vi.fn(),
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search worktrees"]')!;
  await act(async () => type(search, "main"));
  expect(highlightedPath()).toContain("main");
  await act(async () => type(search, "no matches"));
  expect(document.querySelector('[data-active][role="option"]')).toBeNull();
  await act(async () => type(search, ""));
  expect(
    document.querySelector('[role="option"][aria-selected="true"]')?.hasAttribute("data-active"),
  ).toBe(true);
});

it.each([
  { executionCwd: "/repo", current: "main", detached: false },
  { executionCwd: tree.path, current: "feature", detached: false },
  { executionCwd: tree.path, current: "abc1234", detached: true },
])(
  "keeps the $current trigger styling and content when switching to branch mode",
  async ({ executionCwd, current, detached }) => {
    vi.mocked(useProjectBranchesState).mockReturnValue({
      branches: {
        current,
        detached,
        branches: [{ name: "main", remote: null, current: current === "main" }],
      },
      settled: true,
      unreachable: false,
    });
    await act(async () =>
      root.render(
        createElement(WorktreePicker, {
          cwd: "/repo",
          executionCwd,
          onSelect: vi.fn(),
        }),
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    const closedHtml = trigger.innerHTML;
    expect(trigger.classList.contains("-ml-1.5")).toBe(false);
    expect(trigger.getAttribute("data-button-variant")).toBe("chip");
    expect(trigger.getAttribute("data-button-hierarchy")).toBe("ghost");
    // The trigger names the checkout by its icon; no "Worktree" text badge.
    expect(trigger.textContent?.includes("Worktree")).toBe(false);
    expect(trigger.querySelector("svg")?.outerHTML).toBe(
      renderToStaticMarkup(
        createElement(executionCwd === "/repo" ? GitBranch : FolderTree, {
          className: "icon-sm shrink-0",
        }),
      ),
    );
    await act(async () => trigger.click());
    const options = document.querySelectorAll('[role="option"]');
    // Every worktree row has the one branch icon, and no second worktree icon.
    for (const option of options) {
      expect(option.querySelectorAll("svg.lucide-git-branch")).toHaveLength(1);
      expect(option.querySelector("svg.lucide-folder-tree")).toBeNull();
      expect(option.querySelector("svg.lucide-git-branch")?.outerHTML).toBe(
        renderToStaticMarkup(
          createElement(GitBranch, { className: "icon-sm shrink-0", tone: "secondary" }),
        ),
      );
    }
    expect(button("Switch branch in this worktree…").querySelector("svg")?.outerHTML).toBe(
      renderToStaticMarkup(createElement(GitBranch, { className: "icon-sm" })),
    );
    await act(async () => button("Switch branch in this worktree…").click());
    const branchTrigger = container.querySelector<HTMLButtonElement>("button")!;
    expect(document.querySelector('[aria-label="Branch picker"]')).not.toBeNull();
    expect(branchTrigger.className).toBe(trigger.className);
    expect(branchTrigger.innerHTML).toBe(trigger.innerHTML);
    expect(branchTrigger.parentElement?.className).toBe(trigger.parentElement?.className);
    expect(branchTrigger.getAttribute("aria-expanded")).toBe("true");

    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    const restored = container.querySelector<HTMLButtonElement>("button")!;
    expect(restored.getAttribute("aria-label")).toBe("Choose worktree");
    expect(restored.innerHTML).toBe(closedHtml);
    expect(restored.className).toBe(trigger.className);
  },
);

it("uses the shared project picker without leaking late worktree responses", async () => {
  const request = deferred();
  vi.mocked(listWorktrees).mockReturnValueOnce(request.promise).mockResolvedValue(result("second"));
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/first-project",
        recents: [{ path: "/second-project", openedAt: 1 }],
        onRemove: vi.fn(),
      }),
    ),
  );
  expect(container.querySelector("select")).toBeNull();
  const picker = container.querySelector<HTMLButtonElement>('[aria-label^="Switch project"]')!;
  expect(picker.parentElement?.className).toContain("w-fit");
  expect(picker.parentElement?.className).not.toContain("flex-1");
  expect(picker.className.split(/\s+/)).not.toContain("w-full");
  expect(picker.getAttribute("data-button-size")).toBe("sm");
  expect(picker.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
  const create = button("Create worktree");
  expect(create.getAttribute("data-button-size")).toBe("sm");
  // The first project's list is still loading in the body, so Refresh stays disabled instead of spinning twice.
  const refresh = container.querySelector<HTMLButtonElement>('[aria-label="Refresh worktrees"]')!;
  expect(refresh.getAttribute("aria-disabled")).toBe("true");
  expect(refresh.getAttribute("aria-busy")).toBeNull();
  expect(await tooltipText(refresh)).toBe("Wait for the current operation to finish");
  expect(refresh.getAttribute("data-button-variant")).toBe("ghost");
  expect(create.getAttribute("data-button-variant")).toBe("secondary");
  await act(async () => picker.click());
  expect(document.querySelector('input[placeholder="Search projects…"]')).not.toBeNull();
  const secondProject = [
    ...document.querySelectorAll<HTMLButtonElement>('[aria-label="Project picker"] button'),
  ].find((item) => item.textContent?.includes("second-project"))!;
  expect(secondProject.querySelector("svg")).not.toBeNull();
  await act(async () => secondProject.click());
  // Once loaded, the accessible name is the label; a tooltip would only repeat it.
  const loadedRefresh = container.querySelector<HTMLButtonElement>(
    '[aria-label="Refresh worktrees"]',
  )!;
  expect(loadedRefresh.getAttribute("aria-disabled")).toBeNull();
  expect(await tooltipText(loadedRefresh)).toBe("");
  expect(container.querySelector('[aria-label="Reveal second"]')).not.toBeNull();
  const help = container.querySelector('[data-setting-id="worktree-location"]')!;
  expect(help.textContent).toContain("New worktrees are created in");
  await act(async () => request.resolve(result("first")));
  expect(container.querySelector('[aria-label="Reveal first"]')).toBeNull();
  expect(container.querySelector('[aria-label="Reveal second"]')).not.toBeNull();
});

it("searches worktrees by branch and folder, and clears an empty result without mutations", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({
    ...result(),
    worktrees: [
      { ...tree, path: "/repo", branch: "main", isMain: true },
      {
        ...tree,
        path: "/repo-worktrees/alpha-folder",
        branch: "feature/alpha",
      },
      {
        ...tree,
        path: "/repo-worktrees/beta-folder",
        branch: "fix/beta",
        missing: true,
      },
    ],
  });
  const onRemove = vi.fn();
  await act(async () =>
    root.render(createElement(WorktreesPage, { cwd: "/search-worktrees", onRemove })),
  );
  const search = container.querySelector<HTMLInputElement>('[aria-label="Search worktrees"]')!;
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  await act(async () => type(search, " FEATURE/ALPHA "));
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  expect(worktreeDelete(container, '[aria-label="Delete feature/alpha"]')).not.toBeNull();
  await act(async () => type(search, "beta-folder"));
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  expect(unavailable(worktreeDelete(container, '[aria-label="Reveal fix/beta"]'))).toBe(true);
  await act(async () => type(search, "no-matching-worktree"));
  expect(
    [...container.querySelectorAll('[role="status"]')].some((status) =>
      status.textContent?.includes("No results"),
    ),
  ).toBe(true);
  await act(async () => button("Clear search").click());
  expect(search.value).toBe("");
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  expect(onRemove).not.toHaveBeenCalled();
});

it("blocks local deletion after an inventory failure and re-enables it after Retry", async () => {
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue(["workspaces.managed.v1"]);
  vi.mocked(workspaceRequest)
    .mockRejectedValueOnce(new Error("Inventory read failed"))
    .mockResolvedValueOnce([]);
  const onRemove = vi.fn();
  await act(async () =>
    root.render(createElement(WorktreesPage, { cwd: "/inventory-retry", onRemove })),
  );
  const deleteAction = () => worktreeDelete(container, '[aria-label="Delete feature"]');
  expect(container.textContent).toContain("Data has not been verified.");
  expect(container.textContent).not.toContain("Loading managed workspaces…");
  expect(unavailable(deleteAction())).toBe(true);
  await act(async () => deleteAction()!.click());
  expect(button("Delete worktree")).toBeUndefined();
  expect(onRemove).not.toHaveBeenCalled();

  await act(async () => button("Retry").click());
  expect(container.textContent).not.toContain("Data has not been verified.");
  expect(unavailable(deleteAction())).toBe(false);
});

it("keeps full worktree identity visible without revealing or deleting the folder", async () => {
  const path = "/repo-worktrees/a-very-long-worktree-folder-name";
  const branch = "feature/a-long-branch-name-for-the-worktree";
  vi.mocked(listWorktrees).mockResolvedValue({
    ...result(),
    worktrees: [{ ...tree, path, branch }],
  });
  const onRemove = vi.fn();
  await act(async () =>
    root.render(createElement(WorktreesPage, { cwd: "/details-worktree", onRemove })),
  );
  const row = container.querySelector('[role="listitem"]')!;
  expect(row.textContent).toContain("a-very-long-worktree-folder-name");
  const lines = [...row.querySelectorAll("span")].map((node) => node.textContent ?? "");
  expect(lines.some((line) => line.includes(branch))).toBe(true);
  expect(lines.some((line) => line.includes(path))).toBe(true);
  expect(worktreeDelete(row, `[aria-label="Delete ${branch}"]`)).not.toBeNull();
  expect(onRemove).not.toHaveBeenCalled();
});

it("refetches after a Git mutation that arrived during an in-flight read", async () => {
  const request = deferred();
  vi.mocked(listWorktrees)
    .mockReturnValueOnce(request.promise)
    .mockResolvedValue(result("new-worktree"));
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/mutation-during-fetch",
        onRemove: vi.fn(),
      }),
    ),
  );
  await act(async () => notifyGitChanged());
  expect(listWorktrees).toHaveBeenCalledTimes(1);
  await act(async () => request.resolve(result("before-mutation")));
  expect(listWorktrees).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[aria-label="Reveal new-worktree"]')).not.toBeNull();
});

it("selects an existing working copy without checking out a branch", async () => {
  const onSelect = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/repo",
        executionCwd: "/repo",
        onSelect,
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(document.body.textContent).not.toContain("Another worktree opens a new session.");
  const option = document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1];
  await act(async () => option.click());
  expect(onSelect).toHaveBeenCalledWith(tree);
  expect(gitCheckout).not.toHaveBeenCalled();
  expect(document.querySelector('[aria-label="Search worktrees"]')).toBeNull();
});

it("explains that a started session opens another working copy in a new session", async () => {
  const onSelect = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/repo",
        executionCwd: tree.path,
        opensNewSession: true,
        onSelect,
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  const hint = document.querySelector<HTMLElement>('[role="img"][aria-label="Worktrees"]')!;
  expect(hint.tabIndex).toBe(0);
  await act(async () => hint.click());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  vi.useFakeTimers();
  try {
    await act(async () => {
      hint.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "Another worktree opens a new session.",
    );
  } finally {
    vi.useRealTimers();
  }
  await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: "/repo", isMain: true }));
  expect(gitCheckout).not.toHaveBeenCalled();
});

it("can return to the main working copy after a worktree is deleted externally", async () => {
  vi.mocked(useProjectBranchesState).mockReturnValue({
    branches: null,
    settled: true,
    unreachable: true,
  });
  const onSelect = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/repo",
        executionCwd: tree.path,
        onSelect,
      }),
    ),
  );
  const trigger = container.querySelector<HTMLButtonElement>("button")!;
  expect(trigger.disabled).toBe(false);
  expect(trigger.textContent).toContain("Worktree unavailable");
  await act(async () => trigger.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: "/repo", isMain: true }));
});

it("shows session and local-change consequences before removing a worktree", async () => {
  const onRemove = vi.fn().mockResolvedValue(undefined);
  const onDeleted = vi.fn();
  await act(async () =>
    root.render(
      createElement(DeleteWorktreeDialog, {
        cwd: "/repo",
        tree,
        sessionCount: 2,
        onRemove,
        onDeleted,
        onClose: vi.fn(),
      }),
    ),
  );
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.body.textContent).toContain(
    "Sessions using this worktree: 2. They will be kept.",
  );
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(document.body.textContent).toContain(
    "Sessions using this worktree: 2. They will be permanently deleted.",
  );
  expect(document.body.textContent).toContain("All uncommitted and untracked changes");
  const remove = button("Delete worktree and sessions");
  expect(remove.disabled).toBe(false);
  expect(document.querySelector('input[aria-label="Type feature to confirm"]')).toBeNull();
  await act(async () => remove.click());
  expect(onRemove).toHaveBeenLastCalledWith("/repo", tree.path, true, true);
  expect(onDeleted).toHaveBeenCalledOnce();
});

it("shows ignored local data before confirming removal of a clean worktree", async () => {
  const onRemove = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      createElement(DeleteWorktreeDialog, {
        cwd: "/repo",
        tree: { ...tree, dirty: false },
        ignoredEntryCount: 12,
        ignoredEntryPaths: [".env"],
        onRemove,
        onDeleted: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  expect(document.body.textContent).toContain("Ignored entries that will be deleted: 12");
  expect(document.body.textContent).toContain(".env");
  expect(onRemove).not.toHaveBeenCalled();
  await act(async () => button("Delete worktree").click());
  expect(onRemove).toHaveBeenCalledWith("/repo", tree.path, true, false);
});

it("offers cascade deletion for a session-linked worktree but not the main copy", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({
    worktrees: [
      { ...tree, path: "/repo", branch: "main", isMain: true },
      { ...tree, sessionIds: ["session-1"] },
    ],
    defaultRoot: "/repo-worktrees",
  });
  const onDeleteSessions = vi.fn().mockResolvedValue(true);
  const onRemove = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/repo",
        onDeleteSessions,
        onRemove,
      }),
    ),
  );

  expect(worktreeDelete(document, '[aria-label="Delete main"]')).toBeNull();
  expect(document.querySelector('[aria-label="Reveal main"]')).toBeNull();
  const removeFeature = worktreeDelete(document, '[aria-label="Delete feature"]')!;
  expect(removeFeature.disabled).toBe(false);
  await act(async () => removeFeature.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await act(async () => button("Delete worktree and session").click());
  expect(onDeleteSessions).toHaveBeenCalledWith(["session-1"]);
  expect(onRemove).toHaveBeenCalledWith("/repo", tree.path, true, false);
  expect(checkWorktreeRemoval).toHaveBeenCalledWith("/repo", tree.path, true);
  expect(vi.mocked(checkWorktreeRemoval).mock.invocationCallOrder[0]).toBeLessThan(
    onDeleteSessions.mock.invocationCallOrder[0],
  );
  expect(onDeleteSessions.mock.invocationCallOrder[0]).toBeLessThan(
    onRemove.mock.invocationCallOrder[0],
  );
});

it.each(["file", "terminal", "native"] as const)(
  "keeps every session when a %s blocker prevents worktree deletion",
  async (blocker) => {
    vi.mocked(listWorktrees).mockResolvedValue({
      ...result(),
      worktrees: [{ ...tree, sessionIds: ["session-1", "session-2"] }],
    });
    const onDeleteSessions = vi.fn().mockResolvedValue(true);
    const onRemove = vi.fn();
    const onCheckRemove = async (cwd: string, path: string, force: boolean) => {
      const files =
        blocker === "file"
          ? [newFileTab(`${tree.path}/file.ts`, tree.path)]
          : blocker === "terminal"
            ? [newTerminalFile(tree.path)]
            : [];
      assertWorktreeFilesClosed(path, files);
      await checkWorktreeRemoval(cwd, path, force);
    };
    if (blocker === "native") {
      vi.mocked(checkWorktreeRemoval).mockRejectedValue(new Error("This worktree is locked"));
    }
    await act(async () =>
      root.render(
        createElement(WorktreesPage, {
          cwd: `/blocked-${blocker}`,
          onCheckRemove,
          onDeleteSessions,
          onRemove,
        }),
      ),
    );
    await act(async () => worktreeDelete(container, '[aria-label="Delete feature"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    await act(async () => button("Delete worktree and sessions").click());
    expect(onDeleteSessions).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      blocker === "native" ? "locked" : "Close the files and terminals",
    );
  },
);

it("reports partial completion if worktree removal fails after successful preflight", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({
    ...result(),
    worktrees: [{ ...tree, sessionIds: ["session-1"] }],
  });
  const onDeleteSessions = vi.fn().mockResolvedValue(true);
  const onRemove = vi.fn().mockRejectedValue(new Error("Disk unavailable"));
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/late-removal-failure",
        onDeleteSessions,
        onRemove,
      }),
    ),
  );
  await act(async () => worktreeDelete(container, '[aria-label="Delete feature"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await act(async () => button("Delete worktree and session").click());
  expect(onDeleteSessions).toHaveBeenCalledOnce();
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((node) => node.textContent === "Details")!
      .click(),
  );
  const alert = document.body.textContent ?? "";
  expect(alert).toContain("The sessions were deleted, but the worktree was kept.");
  // Regression for #757: the cause is appended without the raw `Error:` prefix.
  expect(alert).not.toContain("Error:");
});

it.each(["partial", "rejected", "worktree", "refresh"] as const)(
  "refreshes the session IDs before retrying a %s deletion failure",
  async (failure) => {
    vi.mocked(listWorktrees).mockResolvedValue({
      ...result(),
      worktrees: [{ ...tree, sessionIds: ["deleted", "remaining"] }],
    });
    const onDeleteSessions = vi.fn().mockResolvedValue(false);
    const onRemove = vi.fn().mockResolvedValue(undefined);
    if (failure === "rejected") {
      onDeleteSessions.mockRejectedValue(new Error("Session deletion failed"));
    } else if (failure === "worktree") {
      onDeleteSessions.mockResolvedValue(true);
      onRemove.mockRejectedValue(new Error("Disk unavailable"));
    }
    await act(async () =>
      root.render(
        createElement(WorktreesPage, {
          cwd: `/retry-${failure}`,
          onDeleteSessions,
          onRemove,
        }),
      ),
    );
    const remove = () => worktreeDelete(container, '[aria-label="Delete feature"]')!;
    await act(async () => remove().click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    const refresh = deferred();
    vi.mocked(listWorktrees).mockReturnValue(refresh.promise);
    await act(async () => button("Delete worktree and sessions").click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(unavailable(remove())).toBe(true);
    expect(onDeleteSessions).toHaveBeenCalledWith(["deleted", "remaining"]);
    const sessionIds = failure === "worktree" ? [] : ["remaining"];
    if (failure === "refresh") {
      await act(async () => refresh.reject(new Error("Refresh unavailable")));
      expect(unavailable(remove())).toBe(true);
      vi.mocked(listWorktrees).mockResolvedValue({
        ...result(),
        worktrees: [{ ...tree, sessionIds }],
      });
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Refresh worktrees"]')!.click(),
      );
    }
    await act(async () => refresh.resolve({ ...result(), worktrees: [{ ...tree, sessionIds }] }));
    expect(unavailable(remove())).toBe(false);
    onDeleteSessions.mockResolvedValue(true);
    onRemove.mockResolvedValue(undefined);
    await act(async () => remove().click());
    if (sessionIds.length) {
      expect(document.body.textContent).toContain(
        "Sessions using this worktree: 1. They will be kept.",
      );
      await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
      await act(async () => button("Delete worktree and session").click());
      expect(onDeleteSessions).toHaveBeenLastCalledWith(["remaining"]);
    } else {
      await act(async () => button("Delete worktree").click());
      expect(onDeleteSessions).toHaveBeenCalledOnce();
    }
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);

it.each([false, true])(
  "offers to keep or delete the last session's worktree (delete worktree: %s)",
  async (deleteWorktree) => {
    // The dialog is one-shot: it confirms once and the owner unmounts it.
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        createElement(DeleteSessionDialog, {
          title: "Feature",
          unusedWorktree: tree.path,
          onClose,
        }),
      ),
    );
    const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(false);
    if (deleteWorktree) await act(async () => checkbox.click());
    await act(async () => button("Delete session").click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenLastCalledWith({
      confirmed: true,
      deleteWorktree,
    });
  },
);

it("uses searchable custom selects in the create worktree dialog", async () => {
  vi.mocked(useProjectBranchesState).mockReturnValue({
    branches: {
      current: "main",
      detached: false,
      branches: [
        { name: "main", remote: null, current: true },
        { name: "feature/search", remote: null, current: false },
        { name: "release", remote: "origin", current: false },
      ],
    },
    settled: true,
    unreachable: false,
  });
  const onCancel = vi.fn();
  await act(async () =>
    root.render(
      createElement(CreateWorktreeDialog, {
        cwd: "/repo",
        baseCwd: "/repo",
        onCreated: vi.fn(),
        onCancel,
      }),
    ),
  );

  expect(document.querySelector("select")).toBeNull();
  const branchType = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (option) => option.textContent === label,
    )!;
  await act(async () => branchType("Existing branch").click());
  let search: HTMLInputElement;

  const existingBranch = document.querySelector<HTMLButtonElement>('[aria-label^="Branch:"]')!;
  expect(existingBranch.textContent).toContain("Choose a branch…");
  await act(async () => existingBranch.click());
  search = document.querySelector<HTMLInputElement>('input[placeholder="Search local branches…"]')!;
  await act(async () => {
    type(search, "feature");
  });
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(document.body.textContent).not.toContain("origin/release");
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(existingBranch.textContent).toContain("feature/search");

  await act(async () => branchType("New branch").click());
  const startFrom = document.querySelector<HTMLButtonElement>('[aria-label^="Start from:"]')!;
  await act(async () => startFrom.click());
  search = document.querySelector<HTMLInputElement>(
    'input[placeholder="Search branches and refs…"]',
  )!;
  expect(search).not.toBeNull();
  await act(async () => type(search, "no-matching-branch"));
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => search.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(true);
  expect(search.isConnected).toBe(true);
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(document.querySelector('input[placeholder="Search branches and refs…"]')).toBeNull();
  expect(document.body.textContent).toContain("Create worktree");
  expect(onCancel).not.toHaveBeenCalled();
});

it("keeps associated sessions by default when deleting a worktree", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({
    ...result(),
    worktrees: [{ ...tree, sessionIds: ["saved", "archived"] }],
  });
  const onDeleteSessions = vi.fn();
  const onRemove = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/keep-sessions",
        onDeleteSessions,
        onRemove,
      }),
    ),
  );
  await act(async () => worktreeDelete(container, '[aria-label="Delete feature"]')!.click());
  await act(async () => button("Delete worktree").click());
  expect(onDeleteSessions).not.toHaveBeenCalled();
  expect(onRemove).toHaveBeenCalledWith("/keep-sessions", tree.path, true, true);
});

it("offers the actual project branch and a worktree picker after removal", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({
    worktrees: [{ ...tree, path: "/repo", branch: "develop", isMain: true }, tree],
    defaultRoot: "/repo-worktrees",
  });
  const onSelect = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/repo",
        executionCwd: tree.path,
        worktreeRemoved: true,
        opensNewSession: true,
        onSelect,
      }),
    ),
  );
  expect(container.textContent).toContain("Worktree unavailable");
  expect(container.textContent).not.toContain("Continue in main");
  const trigger = button("Choose worktree…");
  expect(trigger.disabled).toBe(false);
  await act(async () => trigger.click());
  expect(document.querySelector('[aria-selected="true"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Switch branch in this worktree…");
  const option = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (entry) => entry.textContent?.includes("feature"),
  );
  await act(async () => option!.click());
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: tree.path }));
  await act(async () => button("Continue in develop").click());
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ path: "/repo" }));
});

it("shows actionable remote failure in WorktreePicker for closed recovery and open picker without repeating details or hiding central outages", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({
    worktrees: [{ ...tree, path: "/repo", branch: "develop", isMain: true }, tree],
    defaultRoot: "/repo-worktrees",
  });
  const onSelect = vi
    .fn()
    .mockRejectedValue(
      new Error("Host rejected request: [RPC_TIMEOUT] Host did not answer within 15 s"),
    );
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/repo",
        executionCwd: tree.path,
        worktreeRemoved: true,
        onSelect,
      }),
    ),
  );

  // Closed recovery state: actionable message visible before expansion, raw details behind Details.
  await act(async () => button("Continue in develop").click());
  const closedAlert = container.querySelector('[role="alert"]')!;
  expect(closedAlert.textContent).toContain("Couldn’t select worktree");
  expect(closedAlert.textContent).toContain("This computer didn’t answer in time.");
  expect(closedAlert.textContent).not.toContain("[RPC_TIMEOUT]");

  // Open picker state: actionable message visible before expansion.
  await act(async () => button("Choose worktree…").click());
  const option = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (entry) => entry.textContent?.includes("feature"),
  )!;
  await act(async () => option.click());
  const openAlert = document.querySelector('[data-branch-picker] [role="alert"]')!;
  expect(openAlert.textContent).toContain("Couldn’t select worktree");
  expect(openAlert.textContent).toContain("This computer didn’t answer in time.");
  expect(openAlert.textContent).not.toContain("[RPC_TIMEOUT]");

  // Centrally reported connection outage suppresses the duplicate inline error.
  await act(async () =>
    setConnectionErrorGate((err) => typeof err === "string" && err.includes("RPC_TIMEOUT")),
  );
  expect(document.querySelector('[data-branch-picker] [role="alert"]')).toBeNull();
  await act(async () => setConnectionErrorGate(null));
});

it("keeps a Reveal failure on its worktree row with a local retry", async () => {
  vi.mocked(revealPath)
    .mockRejectedValueOnce(new Error("no file manager"))
    .mockResolvedValueOnce(undefined);
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/reveal-failure",
        onRemove: vi.fn(),
      }),
    ),
  );
  const row = container.querySelector('[role="listitem"]')!;
  await act(async () =>
    row.querySelector<HTMLButtonElement>('[aria-label="Reveal feature"]')!.click(),
  );
  const failure = row.querySelector('[role="alert"]')!;
  expect(failure.textContent).toContain("no file manager");
  expect(failure.textContent).not.toContain("Error: no file manager");
  // The failure is not hoisted into a page-level error above the collection.
  expect([...container.querySelectorAll('[role="alert"]')]).toHaveLength(1);
  await act(async () =>
    [...failure.querySelectorAll("button")]
      .find((node) => node.textContent === "Try again")!
      .click(),
  );
  expect(revealPath).toHaveBeenCalledTimes(2);
  expect(row.querySelector('[role="alert"]')).toBeNull();
});

it("distinguishes unknown, unsupported, and supported remote Host worktree removal", async () => {
  const actual = vi.mocked(useRemoteSupports).getMockImplementation()!;
  try {
    // Pending / unknown capability answer must not claim the Host is outdated.
    vi.mocked(useRemoteSupports).mockReturnValue(undefined);
    await act(async () =>
      root.render(
        createElement(WorktreesPage, {
          cwd: "remote://machine/repo",
          onRemove: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).not.toContain("Settings → Devices & sharing");
    expect(container.textContent).not.toContain("unavailable for a project on a connected");
    expect(button("Create worktree").disabled).toBe(false);
    const pendingDelete = worktreeDelete(container, '[aria-label="Delete feature"]')!;
    expect(unavailable(pendingDelete)).toBe(true);
    expect(await tooltipText(pendingDelete)).toBe("Checking worktree removal…");

    // Explicitly unsupported Host shows localized Host update guidance.
    vi.mocked(useRemoteSupports).mockReturnValue(false);
    await act(async () =>
      root.render(
        createElement(WorktreesPage, {
          cwd: "remote://machine/repo",
          onRemove: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).toContain("Settings → Devices & sharing");
    expect(container.textContent).not.toContain("unavailable for a project on a connected");
    const unsupportedDelete = worktreeDelete(container, '[aria-label="Delete feature"]')!;
    expect(unavailable(unsupportedDelete)).toBe(true);
    expect(await tooltipText(unsupportedDelete)).toContain("Settings → Devices & sharing");
    // Listing and Reveal still follow the machine that owns the path.
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Reveal feature"]')!.disabled,
    ).toBe(false);

    // Supported Host enables removal and hides the update notice.
    vi.mocked(useRemoteSupports).mockReturnValue(true);
    await act(async () =>
      root.render(
        createElement(WorktreesPage, {
          cwd: "remote://machine/repo",
          onRemove: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).not.toContain("Settings → Devices & sharing");
    expect(unavailable(worktreeDelete(container, '[aria-label="Delete feature"]'))).toBe(false);
  } finally {
    vi.mocked(useRemoteSupports).mockImplementation(actual);
  }
});

it("explains why Create worktree is disabled after an initial read failure and enables it after Refresh", async () => {
  vi.mocked(listWorktrees)
    .mockRejectedValueOnce(new Error("git worktree list failed"))
    .mockResolvedValueOnce({
      worktrees: [{ ...tree, path: "/init-fail", branch: "main", isMain: true }, tree],
      defaultRoot: "/init-fail-worktrees",
    });
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/init-fail",
        onRemove: vi.fn(),
      }),
    ),
  );
  const create = button("Create worktree");
  expect(unavailable(create)).toBe(true);
  expect(await tooltipText(create)).toBe(
    "Worktree creation is unavailable until Refresh succeeds.",
  );
  // Keyboard focus also surfaces the disabled explanation even if the roster is filtered.
  const activeTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
    tab.textContent?.includes("Active"),
  );
  if (activeTab) await act(async () => activeTab.click());
  expect(await tooltipText(create)).toBe(
    "Worktree creation is unavailable until Refresh succeeds.",
  );

  const refresh = container.querySelector<HTMLButtonElement>('[aria-label="Refresh worktrees"]')!;
  await act(async () => refresh.click());
  expect(unavailable(button("Create worktree"))).toBe(false);
});

it("says what blocks a connected machine's worktree removal instead of opening the dialog", async () => {
  const actual = vi.mocked(useRemoteSupports).getMockImplementation()!;
  vi.mocked(useRemoteSupports).mockReturnValue(true);
  vi.mocked(reviewRemoteWorktreeRemoval).mockResolvedValue({
    projectCwd: "/repo",
    commonDir: "/repo/.git",
    path: "/repo-worktrees/feature",
    branch: "feature",
    head: "abc",
    status: "",
    unpushed: 3,
    sessionIds: [],
    hasTerminals: false,
    hasAgents: false,
    blockers: [],
    token: "token",
    expiresAt: 0,
  } satisfies RemoteWorktreeRemovalReview);
  try {
    await act(async () =>
      root.render(
        createElement(WorktreesPage, { cwd: "remote://machine/repo", onRemove: vi.fn() }),
      ),
    );
    await act(async () => worktreeDelete(container, '[aria-label="Delete feature"]')!.click());
    expect(reviewRemoteWorktreeRemoval).toHaveBeenCalled();
    expect(container.textContent).toContain(
      "This worktree can’t be removed yet. Push or merge its 3 unpublished commits first.",
    );
    expect(container.textContent).not.toContain("Couldn’t review the worktree for removal");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    vi.mocked(useRemoteSupports).mockImplementation(actual);
  }
});

it("loads, shows and creates for the chosen project's own computer, with readable paths", async () => {
  vi.mocked(getWorkspaceCapabilities).mockResolvedValue([
    "workspaces.managed.v1",
    "workspaces.policy.v1",
    "workspaces.lifecycle.v1",
  ]);
  vi.mocked(listWorktrees).mockImplementation(async (path) => ({
    ...result(),
    defaultRoot: `${path}-worktrees`,
  }));
  // Policy and storage reads fail after they were asked; only where they were asked matters here.
  vi.mocked(workspaceRequest).mockImplementation(async (method) => {
    if (method === "workspaces.list") return [] as never;
    throw new Error("Not read in this test");
  });
  await act(async () =>
    root.render(
      createElement(WorktreesPage, {
        cwd: "/places/app",
        recents: [
          { path: "remote://places-env/srv/shop", openedAt: 2 },
          { path: "/places/app", openedAt: 1 },
        ],
        onRemove: vi.fn(),
      }),
    ),
  );
  const choose = async (name: string) => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label^="Switch project"]')!.click(),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find((row) => row.textContent?.includes(name))!
        .click(),
    );
  };
  const asked = (path: string) =>
    vi
      .mocked(workspaceRequest)
      .mock.calls.filter(([, , context]) => context?.cwd === path)
      .map(([method]) => method);
  const methods = ["workspaces.list", "projects.workspacePolicy.get", "workspaces.storage.status"];
  vi.mocked(workspaceRequest).mockClear();
  await choose("shop");
  expect(vi.mocked(listWorktrees).mock.lastCall?.[0]).toBe("remote://places-env/srv/shop");
  expect(asked("remote://places-env/srv/shop")).toEqual(methods);
  expect(asked("/places/app")).toEqual([]);
  expect(container.textContent).toContain("New worktrees are created in /srv/shop-worktrees");
  expect(container.textContent).not.toContain("remote://");
  await act(async () => button("Create worktree").click());
  expect(vi.mocked(useProjectBranchesState).mock.lastCall?.[0]).toBe(
    "remote://places-env/srv/shop",
  );
  await act(async () => button("Cancel").click());
  vi.mocked(workspaceRequest).mockClear();
  await choose("app");
  expect(asked("/places/app")).toEqual(methods);
});

it("keeps archived projects of a locked group out of the picker", async () => {
  localStorage.setItem(
    "bycoda.archivedProjects",
    JSON.stringify([
      { path: "/work/secret", archivedAt: 1 },
      { path: "/work/old", archivedAt: 1 },
    ]),
  );
  const lock = { lockedGroupIds: new Set(["g"]), lockedProjectKeys: new Set(["/work/secret"]) };
  vi.mocked(useLockSnapshot).mockReturnValue(lock);
  await act(async () =>
    root.render(createElement(WorktreesPage, { cwd: "/work/app", onRemove: vi.fn() })),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label^="Switch project"]')!.click(),
  );
  const rows = [...document.querySelectorAll('[role="option"]')].map((row) => row.textContent);
  expect(rows.some((row) => row?.includes("old"))).toBe(true);
  expect(rows.some((row) => row?.includes("secret"))).toBe(false);
  vi.mocked(useLockSnapshot).mockReturnValue({
    lockedGroupIds: new Set(),
    lockedProjectKeys: new Set(),
  });
});

it("shows the shared notice instead of loading forever for a computer that is turned off", async () => {
  localStorage.setItem("bycoda.disabledMachines", JSON.stringify(["off-env"]));
  vi.mocked(listWorktrees).mockClear();
  await act(async () =>
    root.render(
      createElement(WorktreesPage, { cwd: "remote://off-env/srv/shop", onRemove: vi.fn() }),
    ),
  );
  expect(listWorktrees).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Loading");
  expect(container.querySelector('[aria-label^="Switch project"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="workspace-policy-settings"]')).toBeNull();
});

it("lists worktrees as the sidebar picker does: changes first, then main and clean, missing hidden", async () => {
  const main = {
    ...tree,
    path: "/parity",
    branch: "main",
    isMain: true,
    dirty: false,
    unpushed: 0,
  };
  const clean = {
    ...tree,
    path: "/parity-clean",
    branch: "clean",
    dirty: false,
    unpushed: 0,
  };
  const gone = { ...tree, path: "/parity-gone", branch: "gone", missing: true };
  vi.mocked(listWorktrees).mockResolvedValue({
    ...result(),
    worktrees: [clean, gone, tree, main],
  });
  await act(async () =>
    root.render(
      createElement(WorktreePicker, {
        cwd: "/parity",
        executionCwd: "/parity",
        onSelect: vi.fn(),
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  const rows = [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent);
  expect(rows).toHaveLength(3);
  // Work first (uncommitted changes lead), then the project folder, then clean ones.
  expect(rows[0]).toContain("feature");
  expect(rows[1]).toContain("main");
  expect(rows[2]).toContain("clean");
});
