// @vitest-environment happy-dom
import { Activity, act, createElement } from "react";
import { PullRequestOpenContext } from "./PullRequestOpenContext";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGitIndex, resetGitIndexStore } from "../model/gitIndexStore";
import { resetGitResourceCache } from "../hooks/useGitResource";
import { useProjectsDiffStats } from "../hooks/useProjectDiffStats";
import { resetGitPanelState, withGitOperation } from "../model/gitPanelState";

vi.mock("../../../shared/model/appConfirm", async () => {
  const { ask } = await import("@tauri-apps/plugin-dialog");
  return {
    confirmInApp: (request: { title: string; message: string; confirmLabel: string }) =>
      ask(request.message, { title: request.title, okLabel: request.confirmLabel }),
  };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(async () => true),
  message: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => {}),
}));

const { invalidateWatchedFiles, branchPr, prService } = vi.hoisted(() => ({
  /** Whether the Host serves pull requests; an outdated one answers false. */
  prService: { supported: true },
  invalidateWatchedFiles: vi.fn(),
  /** The branch's pull request as tests steer it; the Host mock below answers with it. */
  branchPr: vi.fn(async (_cwd: string): Promise<GitPr | null> => null),
}));

vi.mock("../../../platform/tauri/fs", () => ({
  saveGeneratedImage: vi.fn(),
  deleteGeneratedImages: vi.fn(),
  gitDiffIndex: vi.fn(),
  gitDiffFiles: vi.fn(async () => index()),
  gitDiffStats: vi.fn(async () => ({ files: 0, additions: 0, deletions: 0 })),
  gitTrustRepository: vi.fn(async () => {}),
  gitInit: vi.fn(async () => {}),
  gitHistory: vi.fn(async () => ({ head: null, commits: [] })),
  gitOperationState: vi.fn(async () => null),
  gitConflicts: vi.fn(async () => []),
  gitOperationStatus: vi.fn(async () => ({ operation: null, conflicts: [] })),
  gitStashList: vi.fn(async () => []),
  gitStashAction: vi.fn(async () => {}),
  gitStashClear: vi.fn(async () => {}),
  gitBranches: vi.fn(async () => ({
    current: "main",
    detached: false,
    branches: [],
  })),
  gitCheckout: vi.fn(async () => {}),
  gitCreateBranch: vi.fn(async () => {}),
  gitStash: vi.fn(async () => {}),
  isCheckoutBlockedByChanges: vi.fn(() => false),
  gitRemotes: vi.fn(async () => []),
  gitTags: vi.fn(async () => []),
  gitPull: vi.fn(async () => {}),
  gitPush: vi.fn(async () => {}),
  gitSync: vi.fn(async () => {}),
  gitFetch: vi.fn(async () => {}),
  gitCommit: vi.fn(async () => {}),
  gitHeadMessage: vi.fn(async () => ""),
  gitStageAll: vi.fn(async () => {}),
  gitUnstageAll: vi.fn(async () => {}),
  gitDiscardAll: vi.fn(async () => {}),
  gitStageFile: vi.fn(async () => {}),
  gitStageFiles: vi.fn(async () => {}),
  gitDiscardFiles: vi.fn(async () => {}),
  gitUnstageFiles: vi.fn(async () => {}),
  gitUnstageFile: vi.fn(async () => {}),
  gitDiscardFile: vi.fn(async () => {}),
  gitPrCreate: vi.fn(async () => ""),
  gitRangeContext: vi.fn(),
  notifyGitChanged: vi.fn(),
  subscribeGitChanged: vi.fn(() => () => {}),
  isGitWatched: vi.fn(() => false),
  basename: (path: string) => path.split("/").pop() ?? path,
}));

vi.mock("../../../integrations/harness", () => ({
  generateCommitMessage: vi.fn(async () => ""),
  generatePrContent: vi.fn(async () => null),
  canRunHarnessTextPrompt: vi.fn(() => true),
}));
vi.mock("../model/gitTextGeneration", () => ({
  generateCommitMessage: vi.fn(async () => ""),
  generatePrContent: vi.fn(async () => null),
  prContentFromCommits: vi.fn(),
}));

vi.mock("../../files/model/fileWatch", () => ({
  invalidateWatchedFiles,
  nudgeWatchedFiles: vi.fn(),
}));

// The pull request's checks section has its own tests; here only the lookups matter.
vi.mock("./GitPullRequestSection", () => ({ GitPullRequestSection: () => null }));
vi.mock("../../inbox/model/inboxSelfActivity", () => ({
  recordInboxSelfActivity: vi.fn(),
}));
// The branch's pull request comes from the Host's `pullRequests.forBranch`, for the panel's
// status and the create-PR "already exists" check alike, answered here in the snapshot shape.
vi.mock("../../connections/public/hostFeatureClient", async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import("../../connections/public/hostFeatureClient")>()),
    hostSupports: vi.fn(async () => prService.supported),
    hostFeatureRequest: vi.fn(async (cwd: string, _capability: string, method: string) => {
      if (method !== "pullRequests.forBranch") throw new Error(`Unexpected ${method}`);
      const pr = await branchPr(cwd);
      return {
        snapshot: pr && {
          ref: { host: "github.com", repo: "acme/app", number: pr.number },
          title: pr.title,
          url: pr.url,
          state: pr.state,
        },
      };
    }),
  };
});

import { ChangeList, GitChangesPanel as GitChangesPanelView, GIT_POLL_MS } from "./GitChangesPanel";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";

const GitChangesPanel = withQueryClient(GitChangesPanelView);
import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitHeadMessage,
  gitFetch,
  gitSync,
  gitStash,
  gitStashList,
  gitStashAction,
  gitStashClear,
  gitOperationState,
  gitRemotes,
  gitTags,
  gitDiffIndex,
  gitDiffFiles,
  gitDiffStats,
  gitTrustRepository,
  gitInit,
  gitPrCreate,
  gitPull,
  gitPush,
  gitRangeContext,
  gitStageFile,
  gitStageFiles,
  gitDiscardFiles,
  gitUnstageFiles,
  gitStageAll,
  gitDiscardAll,
  gitDiscardFile,
  gitUnstageFile,
  notifyGitChanged,
  subscribeGitChanged,
} from "../../../platform/tauri/fs";
import {
  generateCommitMessage,
  generatePrContent,
  prContentFromCommits,
} from "../model/gitTextGeneration";
import { PrGenerationError } from "../model/prGenerationError";
import { getDomainLanguagePreference, setDomainLanguagePreference } from "../../../shared/i18n";
import { recordRemoteCapabilities } from "../../connections/model/connections";
import { GIT_ACTIONS, GIT_STASH_CLEAR_SNAPSHOT } from "../../connections/public/remoteCapabilities";
import { remotePath } from "../../connections/public/remoteProjects";
import { ask } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { GitChangedFile, GitDiffIndex, GitPr } from "../../../platform/tauri/fs";

function index(overrides: Partial<GitDiffIndex> = {}): GitDiffIndex {
  return {
    branch: "feature/pull",
    head: "abc123",
    files: [],
    additions: 0,
    deletions: 0,
    remote: null,
    upstream: null,
    defaultBranch: "main",
    ahead: 0,
    behind: 0,
    aheadOfDefault: 0,
    headPushed: true,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

/** Hovers a control until the shared tooltip opens and returns its text (key caps included). */
async function tooltipText(element: HTMLElement): Promise<string> {
  await act(async () => {
    element.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(520);
  });
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  await act(async () => {
    element.dispatchEvent(new Event("pointerout", { bubbles: true }));
  });
  return text;
}

/** Tree folder toggles are named by their visible folder name; find one by path through its stage action. */
function folderToggle(path: string): HTMLButtonElement | null {
  return (
    container
      .querySelector(
        `[aria-label="Stage Changes in ${path}"], [aria-label="Unstage Changes in ${path}"]`,
      )
      ?.closest('[role="row"]')
      ?.querySelector<HTMLButtonElement>("button[aria-expanded]:not([aria-haspopup])") ?? null
  );
}

describe("changed file context menus", () => {
  it.each(["list", "tree"] as const)("offers file and index actions in %s view", async (view) => {
    const onOpenFile = vi.fn();
    const onOpenInEditor = vi.fn();
    const onAction = vi.fn();
    act(() =>
      root.render(
        createElement(
          "ul",
          null,
          createElement(ChangeList, {
            files: [changedFile("src/app.ts")],
            view,
            kind: "unstaged",
            busy: null,
            onOpenFile,
            onOpenInEditor,
            onAction,
            onFolderAction: vi.fn(),
          }),
        ),
      ),
    );
    const row = container.querySelector<HTMLButtonElement>('button[aria-label="src/app.ts"]')!;
    const openMenu = () => {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 100,
        clientY: 80,
      });
      act(() => row.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      return document.querySelector<HTMLElement>('[aria-label="Changed file actions"]')!;
    };
    const menu = openMenu();
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(
      items.some((button) => /Reveal in|Open containing folder/.test(button.textContent!)),
    ).toBe(true);
    expect(items.some((button) => button.textContent === "Discard Changes")).toBe(true);
    await act(async () => items.find((button) => button.textContent === "View Changes")!.click());
    expect(onOpenFile).toHaveBeenCalledWith("/repo/src/app.ts", "unstaged");
    const stage = Array.from(
      openMenu().querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((button) => button.textContent === "Stage Changes")!;
    await act(async () => stage.click());
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ relative: "src/app.ts" }),
      "stage",
    );
    const open = Array.from(
      openMenu().querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((button) => button.textContent?.startsWith("Open in "))!;
    await act(async () => open.click());
    expect(onOpenInEditor).toHaveBeenCalledWith("/repo/src/app.ts", true);
  });

  it("keeps reveal enabled while index actions are busy", () => {
    act(() =>
      root.render(
        createElement(
          "ul",
          null,
          createElement(ChangeList, {
            files: [changedFile("app.ts")],
            view: "list",
            kind: "staged",
            busy: "app.ts",
            onOpenFile: vi.fn(),
            onAction: vi.fn(),
            onFolderAction: vi.fn(),
          }),
        ),
      ),
    );
    act(() =>
      container
        .querySelector('button[aria-label="app.ts"]')!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const items = Array.from(
      document
        .querySelector('[aria-label="Changed file actions"]')!
        .querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    expect(items.find((button) => button.textContent === "Unstage Changes")!.disabled).toBe(true);
    expect(
      items.find((button) => /Reveal in|Open containing folder/.test(button.textContent!))!
        .disabled,
    ).toBe(false);
    expect(items.some((button) => button.textContent === "Discard Changes")).toBe(false);
  });
});

beforeEach(() => {
  vi.mocked(ask).mockReset().mockResolvedValue(true);
  vi.mocked(gitDiscardFile).mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("alert", vi.fn());
  localStorage.clear();
  vi.useFakeTimers();
  resetGitIndexStore();
  resetGitPanelState();
  resetGitResourceCache();
  vi.mocked(branchPr).mockReset().mockResolvedValue(null);
  prService.supported = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.mocked(gitDiffIndex).mockReset();
  vi.mocked(gitPull).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitPush).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitFetch).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitSync).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitStash).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitStashList).mockReset().mockResolvedValue([]);
  vi.mocked(gitStashAction).mockReset().mockResolvedValue(undefined);
  vi.mocked(generateCommitMessage).mockReset();
  vi.mocked(gitStageAll).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitDiscardAll).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitStageFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitStageFiles).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitDiscardFiles).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitUnstageFiles).mockReset().mockResolvedValue(undefined);
  vi.mocked(gitUnstageFile).mockReset().mockResolvedValue(undefined);
  vi.mocked(notifyGitChanged).mockReset();
  vi.mocked(subscribeGitChanged).mockImplementation(() => () => {});
  invalidateWatchedFiles.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

async function fillCommitMessage(text: string) {
  const textarea = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      text,
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("GitChangesPanel branch switching", () => {
  it("switches the panel checkout from the header and refreshes its changes", async () => {
    const cwd = "/panel-branch-switch";
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ ahead: 2, behind: 1 }));
    vi.mocked(gitBranches).mockResolvedValue({
      current: "feature/pull",
      detached: false,
      branches: [
        { name: "feature/pull", current: true, remote: null },
        { name: "main", current: false, remote: null },
      ],
    });
    await act(async () =>
      root.render(
        createElement(GitChangesPanel, {
          cwd,
          enabled: true,
          onOpenFile: vi.fn(),
          onOpenAllChanges: vi.fn(),
          onOpenCommit: vi.fn(),
        }),
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      'header button[aria-label="Branch feature/pull"]',
    )!;
    expect(trigger).not.toBeNull();
    expect(trigger.disabled).toBe(false);
    expect(container.querySelector("header")?.textContent).not.toContain("↑2");
    expect(container.querySelector("header")?.textContent).not.toContain("↓1");
    let release!: () => void;
    let operation!: Promise<void>;
    await act(async () => {
      operation = withGitOperation(
        cwd,
        "Fetching…",
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
    });
    expect(trigger.disabled).toBe(true);
    await act(async () => {
      release();
      await operation;
    });
    expect(trigger.disabled).toBe(false);
    await act(async () => trigger.click());
    const picker = document.querySelector("[data-branch-picker]")!;
    expect(picker).not.toBeNull();
    const main = [...picker.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent?.trim() === "main",
    )!;
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ branch: "main" }));
    vi.mocked(gitDiffIndex).mockClear();
    await act(async () => main.click());
    expect(gitCheckout).toHaveBeenCalledWith(cwd, "main", null);
    expect(gitDiffIndex).toHaveBeenCalledWith(cwd);
    expect(invalidateWatchedFiles).toHaveBeenCalled();
    expect(container.querySelector('header button[aria-label="Branch main"]')).not.toBeNull();
    expect(document.querySelector("[data-branch-picker]")).toBeNull();
  });
});

describe("GitChangesPanel commit message generation", () => {
  it("keeps a single stop control in the commit field and ignores a cancelled summary", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("theme.css")] }));
    let finish!: (message: string) => void;
    vi.mocked(generateCommitMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel("/summary-cancel");
    await fillCommitMessage("Keep me");
    expect(container.querySelector("[data-git-summary]")).toBeNull();
    await chooseCommitOption("Summarize");
    const stop = container.querySelector<HTMLButtonElement>(
      '[aria-label="Stop commit message generation"]',
    )!;
    expect(stop.getAttribute("aria-busy")).toBe("true");
    expect(
      container.querySelectorAll('[aria-label="Stop commit message generation"]'),
    ).toHaveLength(1);
    await act(async () => stop.click());
    await act(async () => finish("Late result"));
    expect(container.textContent).not.toContain("Late result");
    expect(container.querySelector("textarea")?.value).toBe("Keep me");
    expect(container.querySelector('[aria-label="Generate commit message"]')).not.toBeNull();
  });
  it("retries an empty summary in place and preserves the exact suggested draft", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("theme.css")] }));
    const message = "Update the theme\n\n- Align tabs\n- Fix contrast";
    vi.mocked(generateCommitMessage).mockResolvedValueOnce(" ").mockResolvedValueOnce(message);
    await renderPanel("/summary-retry");
    await fillCommitMessage("Original");
    await chooseCommitOption("Summarize");
    const list = container.querySelector("[data-git-file-list]")!;
    expect(list.textContent).toContain("Couldn’t generate commit message");
    await act(async () =>
      [...list.querySelectorAll("button")]
        .find((b) => b.textContent === "Retry" || b.getAttribute("aria-label") === "Retry")!
        .click(),
    );
    expect(list.textContent).not.toContain("AI message ready.");
    expect(list.textContent).toContain("Update the theme");
    expect([...list.querySelectorAll("ul.list-disc > li")].map((item) => item.textContent)).toEqual(
      ["Align tabs", "Fix contrast"],
    );
    expect(container.querySelector("textarea")?.value).toBe("Original");
    await act(async () =>
      [...list.querySelectorAll("button")].find((b) => b.textContent === "Use AI message")!.click(),
    );
    expect(container.querySelector("textarea")?.value).toBe(message);
  });
  it("previews an AI summary without replacing the draft until requested", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("login.ts")] }));
    vi.mocked(generateCommitMessage).mockResolvedValue("Shorten the idle timeout");
    await renderPanel("/summary-preview");
    await fillCommitMessage("My draft");
    await chooseCommitOption("Summarize");
    expect(container.textContent).toContain("Shorten the idle timeout");
    expect(container.querySelector("textarea")?.value).toBe("My draft");
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Use AI message"))!
        .click(),
    );
    expect(container.querySelector("textarea")?.value).toBe("Shorten the idle timeout");
  });
  it.each(["pending", "ready"])(
    "warns when an unstaged file changes while the summary is %s",
    async (phase) => {
      const file = changedFile("theme.css", { staged: false, unstaged: true, additions: 1 });
      vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [file] }));
      let finish!: (message: string) => void;
      vi.mocked(generateCommitMessage).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await renderPanel("/summary-working-tree-" + phase);
      await chooseCommitOption("Summarize");
      if (phase === "ready") await act(async () => finish("Adjust spacing"));
      vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [{ ...file, additions: 4 }] }));
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
          .click(),
      );
      if (phase === "pending") await act(async () => finish("Adjust spacing"));
      expect(container.textContent).toContain("Changes updated. Review the message.");
      expect(container.querySelector("textarea")?.value).toBe("");
    },
  );
  it("enables generation for a remote repository and applies its result", async () => {
    const cwd = "remote://generation-host/home/repo";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ files: [{ ...changedFile("src/app.ts"), staged: true, unstaged: false }] }),
    );
    vi.mocked(generateCommitMessage).mockResolvedValue("Fix remote generation");
    await renderPanel(cwd);
    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="Generate commit message"]',
    )!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(generateCommitMessage).toHaveBeenCalledWith(cwd, undefined, expect.any(AbortSignal));
    expect(container.querySelector("textarea")?.value).toBe("Fix remote generation");
  });

  it("blocks commits during generation, then keeps the result after staging changes", async () => {
    vi.mocked(gitCommit).mockClear();
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ files: [{ ...changedFile("src/app.ts"), staged: true, unstaged: true }] }),
    );
    let finish!: (message: string) => void;
    vi.mocked(generateCommitMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel("/generation-header-race");
    await fillCommitMessage("Retained draft");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click(),
    );
    await openBranchMenu();
    const commitMenu = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Commit",
    )!;
    await act(async () => commitMenu.click());
    const stagedCommit = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.trim() === "Commit Staged")!;
    expect(stagedCommit.disabled).toBe(true);
    expect(gitCommit).not.toHaveBeenCalled();
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    const stage = container.querySelector<HTMLButtonElement>('[aria-label="Stage Changes"]')!;
    expect(stage.disabled).toBe(false);
    await act(async () => stage.click());
    expect(gitStageFile).toHaveBeenCalledWith("/generation-header-race", "src/app.ts");
    await act(async () => finish("Stale generated message"));
    expect(container.querySelector("textarea")?.value).toBe("Stale generated message");
    expect(container.textContent).toContain("Changes updated. Review the message.");
    const dismiss = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss notice"]',
    )!;
    await act(async () => dismiss.click());
    expect(container.textContent).not.toContain("Changes updated. Review the message.");
    expect(container.querySelector("textarea")?.value).toBe("Stale generated message");
    expect(generateCommitMessage).toHaveBeenCalledTimes(1);
    expect(gitCommit).not.toHaveBeenCalled();
  });

  it("offers the generated message without overwriting edits made during generation", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("src/app.ts")] }));
    let finish!: (message: string) => void;
    vi.mocked(generateCommitMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel("/generation-edited-draft");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click(),
    );
    await fillCommitMessage("My edited draft");
    await act(async () => finish("AI commit message"));
    const useMessage = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Use AI message",
    )!;
    expect(container.querySelector("textarea")?.value).toBe("My edited draft");
    await act(async () => useMessage.click());
    expect(container.querySelector("textarea")?.value).toBe("AI commit message");
    expect(generateCommitMessage).toHaveBeenCalledTimes(1);
  });
  it("keeps a generated message when only unstaged files change meanwhile", async () => {
    const staged = { ...changedFile("src/app.ts"), staged: true, unstaged: false };
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [staged] }));
    let finish!: (message: string) => void;
    vi.mocked(generateCommitMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel("/generation-unstaged-edit");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click(),
    );
    // An agent edits files while the message is generated: the staged row's
    // combined line counts move and a new unstaged file appears.
    const reads = vi.mocked(gitDiffIndex).mock.calls.length;
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [{ ...staged, additions: 9, unstaged: true }, changedFile("src/other.ts")],
      }),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
        .click(),
    );
    expect(vi.mocked(gitDiffIndex).mock.calls.length).toBeGreaterThan(reads);
    await act(async () => finish("feat: add app"));
    expect(container.querySelector("textarea")?.value).toBe("feat: add app");
    expect(container.textContent).not.toContain("Changes updated. Review the message.");
  });
  it.each([false, true])("uses saved model (commit override: %j)", async (override) => {
    const legacy = {
      harness: "claude",
      model: "claude:sonnet-5",
      modelSettings: { advisor: "opus" },
    };
    const choice = override
      ? {
          harness: "claude",
          model: "claude:opus-5-5",
          modelSettings: { effort: "high", fast: "true" },
        }
      : legacy;
    localStorage.setItem("bycoda.gitGeneration.v1:/repo", JSON.stringify(legacy));
    if (override) {
      localStorage.setItem("bycoda.gitCommitGeneration.v1:/repo", JSON.stringify(choice));
    }
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          {
            path: "/repo/file.ts",
            relative: "file.ts",
            status: "modified",
            staged: true,
            unstaged: false,
            additions: 1,
            deletions: 0,
          },
        ],
      }),
    );
    vi.mocked(generateCommitMessage).mockResolvedValue("Fix generation");
    await renderPanel();
    expect(container.querySelector('[aria-label="AI generation settings"]')).toBeNull();
    expect(container.querySelector('[aria-label="Generate commit message"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Commit and pull request generation");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click(),
    );
    expect(generateCommitMessage).toHaveBeenCalledWith(
      "/repo",
      undefined,
      expect.any(AbortSignal),
      expect.objectContaining({
        harness: "claude",
        model: choice.model,
        modelSettings: expect.objectContaining(choice.modelSettings),
      }),
    );
  });
  it("preserves the draft on generation failure and clears the error after a successful retry", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          {
            path: "/repo/file.ts",
            relative: "file.ts",
            status: "modified",
            staged: true,
            unstaged: false,
            additions: 1,
            deletions: 0,
          },
        ],
      }),
    );
    vi.mocked(generateCommitMessage)
      .mockRejectedValueOnce(new Error("Provider authentication required"))
      .mockResolvedValueOnce("Fix generated message");
    await renderPanel();
    await fillCommitMessage("Existing draft");
    const generate = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click();
    await act(async () => generate());
    expect(container.querySelector("textarea")?.value).toBe("Existing draft");
    expect(container.textContent).not.toContain("Provider authentication required");
    await act(async () => {
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Details")!
        .click();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Provider authentication required",
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Close"]')!.click(),
    );
    await act(async () => generate());
    expect(container.querySelector("textarea")?.value).toBe("Fix generated message");
    expect(container.textContent).not.toContain("Provider authentication required");
  });

  it("cancels promptly and ignores a late result after a retry", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          {
            path: "/repo/change.ts",
            relative: "change.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            staged: true,
            unstaged: false,
          },
        ],
      }),
    );
    let resolveFirst!: (message: string) => void;
    vi.mocked(generateCommitMessage)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce("New message");
    await renderPanel();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click();
    });
    const signal = vi.mocked(generateCommitMessage).mock.calls[0]?.[2];
    expect(signal?.aborted).toBe(false);

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[aria-label="Stop commit message generation"]')!
        .click();
    });
    expect(signal?.aborted).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')
        ?.disabled,
    ).toBe(false);
    expect(container.querySelector("textarea")?.disabled).toBe(false);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click();
    });
    expect(container.querySelector("textarea")?.value).toBe("New message");

    await act(async () => resolveFirst("Old message"));
    expect(container.querySelector("textarea")?.value).toBe("New message");
  });
});

afterEach(() => {
  act(() => root.unmount());
  vi.clearAllTimers();
  vi.useRealTimers();
  container.remove();
  document.body.querySelectorAll("[data-popover-side]").forEach((element) => element.remove());
  vi.unstubAllGlobals();
});

async function renderPanel(cwd = "/repo", expanded?: boolean) {
  act(() =>
    root.render(
      createElement(GitChangesPanel, {
        key: cwd,
        cwd,
        enabled: true,
        embedded: expanded !== undefined,
        repository:
          expanded !== undefined ? { name: "api", expanded, onToggle: vi.fn() } : undefined,
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  await act(async () => {});
}

it.each([
  { label: "Push", upstream: "origin/feature/pull", ahead: 2, behind: 0, command: gitPush },
  { label: "Publish Branch", upstream: null, ahead: 2, behind: 0, command: gitPush },
  { label: "Pull", upstream: "origin/feature/pull", ahead: 0, behind: 2, command: gitPull },
  { label: "Sync changes", upstream: "origin/feature/pull", ahead: 2, behind: 2, command: gitSync },
])(
  "runs only the advertised $label operation on the remote checkout",
  async ({ label, upstream, ahead, behind, command }) => {
    const cwd = "remote://test-host/projects/clinic";
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ remote: "origin", upstream, ahead, behind }));
    await renderPanel(cwd);
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.startsWith(label),
    )!;
    await act(async () => button.click());
    expect(command).toHaveBeenCalledExactlyOnceWith(cwd);
    for (const other of [gitPush, gitPull, gitSync].filter((operation) => operation !== command)) {
      expect(other).not.toHaveBeenCalled();
    }
  },
);

it("keeps Push progress on its action through remount and prevents duplicate requests", async () => {
  let finish!: () => void;
  vi.mocked(gitPush).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(gitDiffIndex).mockResolvedValue(
    index({ remote: "origin", upstream: "origin/feature/pull", ahead: 2 }),
  );
  await renderPanel("/sync-feedback");
  const action = () =>
    // While pending, the action shows its progress text in place of the label.
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Push") || button.textContent?.includes("Syncing…"),
    )!;
  await act(async () => {
    action().click();
    action().click();
  });
  expect(gitPush).toHaveBeenCalledTimes(1);
  expect(action().getAttribute("aria-busy")).toBe("true");
  expect(action().disabled).toBe(false);
  expect(container.querySelector('header [role="status"]')).toBeNull();
  await renderPanel("/sync-feedback", false);
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(container.querySelector('header [role="status"]')?.textContent).toBe("Syncing…");
  await renderPanel("/sync-feedback", true);
  expect(container.querySelector('header [role="status"]')).toBeNull();
  expect(action().getAttribute("aria-busy")).toBe("true");
  await renderPanel("/other-checkout");
  expect(action().getAttribute("aria-busy")).toBeNull();
  await renderPanel("/sync-feedback");
  expect(action().getAttribute("aria-busy")).toBe("true");
  await act(async () => finish());
  expect(action().getAttribute("aria-busy")).toBeNull();
});

it("retains stash action feedback across checkout switches and recovers after failure", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(gitStash).mockImplementationOnce(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  );
  vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("keep.ts")] }));
  vi.mocked(gitStashList).mockResolvedValue([
    { sha: "a".repeat(40), index: 0, message: "WIP", timestamp: 0 },
  ]);
  await renderPanel("/stash-feedback");
  // While it runs, the action is named by its loading label in the Stashes heading.
  const action = () =>
    document.querySelector<HTMLButtonElement>(
      '[aria-label="Stash all changes"], [aria-label="Stashing…"]',
    )!;
  await act(async () => {
    action().click();
    action().click();
  });
  expect(gitStash).toHaveBeenCalledTimes(1);
  expect(action().getAttribute("aria-busy")).toBe("true");
  await renderPanel("/other-checkout");
  expect(action().getAttribute("aria-busy")).toBeNull();
  await renderPanel("/stash-feedback");
  expect(action().getAttribute("aria-busy")).toBe("true");
  await act(async () => reject(new Error("index.lock exists")));
  expect(action().getAttribute("aria-busy")).toBeNull();
  expect(container.textContent).toContain("Couldn’t update stash");
  expect(container.textContent).toContain("keep.ts");
  await act(async () => action().click());
  expect(gitStash).toHaveBeenCalledTimes(2);
});

it.each([
  { grouped: false, ahead: 1, behind: 0 },
  { grouped: true, ahead: 1, behind: 0 },
  { grouped: true, ahead: 0, behind: 2 },
  { grouped: true, ahead: 3, behind: 2 },
])("shows sync counts only on the sync action: %j", async ({ grouped, ahead, behind }) => {
  vi.mocked(gitDiffIndex).mockResolvedValue(
    index({ remote: "origin", upstream: "origin/feature/pull", ahead, behind }),
  );
  await act(async () =>
    root.render(
      createElement(GitChangesPanel, {
        cwd: `/repo-sync-summary-${grouped}-${ahead}-${behind}`,
        enabled: true,
        embedded: grouped,
        repository: grouped ? { name: "api", expanded: true, onToggle: vi.fn() } : undefined,
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  const sync = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes(ahead && behind ? "Sync changes" : behind ? "Pull" : "Push"),
  )!;
  expect(sync).toBeDefined();
  expect(sync.disabled).toBe(false);
  for (const [count, direction] of [
    [ahead, "unpushed"],
    [behind, "incoming"],
  ] as const) {
    if (!count) continue;
    const label = `${count} ${direction} commit${count === 1 ? "" : "s"}`;
    expect(container.querySelectorAll(`[aria-label="${label}"]`)).toHaveLength(1);
    expect(sync.querySelector(`[aria-label="${label}"]`)?.textContent).toBe(String(count));
    expect(container.querySelector("header")?.textContent).not.toContain(
      `${direction === "unpushed" ? "↑" : "↓"}${count}`,
    );
  }
  expect(container.textContent).toContain(
    ahead && behind ? "Diverged from origin/feature/pull" : "No uncommitted changes",
  );
});

it("does not label default-branch distance as upstream divergence or outgoing commits", async () => {
  vi.mocked(gitDiffIndex).mockResolvedValue(
    index({ remote: "origin", upstream: null, ahead: 785, behind: 2, aheadOfDefault: 785 }),
  );
  const render = (expanded: boolean) =>
    act(async () =>
      root.render(
        createElement(GitChangesPanel, {
          cwd: "/repo",
          enabled: true,
          embedded: true,
          repository: { name: "api", expanded, onToggle: vi.fn() },
          onOpenFile: vi.fn(),
          onOpenAllChanges: vi.fn(),
          onOpenCommit: vi.fn(),
        }),
      ),
    );
  await render(false);
  expect(container.querySelector("header")?.textContent).not.toContain("Outgoing commits");
  await render(true);
  expect(container.textContent).toContain("Publish Branch");
  expect(container.textContent).toContain("No uncommitted changes");
});

it("keeps workspace rows collapsed and stages through the checkout's overflow menu", async () => {
  vi.mocked(gitDiffIndex).mockResolvedValue(
    index({
      upstream: "origin/feature/pull",
      files: [changedFile("src/app.ts")],
      ahead: 2,
      behind: 1,
    }),
  );
  const toggle = vi.fn();
  await act(async () =>
    root.render(
      createElement(GitChangesPanel, {
        cwd: "/repo",
        enabled: true,
        embedded: true,
        repository: { name: "api", expanded: false, onToggle: toggle },
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  expect(
    container.querySelector("header button[aria-expanded]")!.getAttribute("aria-expanded"),
  ).toBe("false");
  expect(container.querySelector("textarea")!.closest(".hidden")).not.toBeNull();
  expect(container.querySelector("header")?.textContent).toContain("↑2");
  expect(container.querySelector("header")?.textContent).toContain("↓1");
  expect(container.textContent).not.toContain("GRAPH");
  expect(container.querySelector('header button[aria-label="Stage all changes"]')).toBeNull();
  await openBranchMenu();
  const changes = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === "Changes",
  )!;
  await act(async () => changes.click());
  const stage = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.includes("Stage all changes"),
  )!;
  await act(async () => stage.click());
  expect(toggle).toHaveBeenCalledWith(true);
  expect(gitStageAll).toHaveBeenCalledWith("/repo");
});

it("automatically expands a workspace row with an unfinished rebase", async () => {
  vi.mocked(gitDiffIndex).mockResolvedValue(index({ conflicts: [], operation: "rebase" }));
  await act(async () =>
    root.render(
      createElement(GitChangesPanel, {
        cwd: "/repo-rebase",
        enabled: true,
        embedded: true,
        repository: { name: "mobile", onToggle: vi.fn() },
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  expect(
    container.querySelector("header button[aria-expanded]")!.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(container.textContent).toContain("Continue");
});

it("shows live detached HEAD instead of a stale worktree branch label", async () => {
  vi.mocked(gitDiffIndex).mockResolvedValue(index({ branch: null, head: "1234567abcdef" }));
  await act(async () =>
    root.render(
      createElement(GitChangesPanel, {
        cwd: "/repo-detached",
        enabled: true,
        embedded: true,
        repository: {
          name: "repo-detached",
          checkout: {
            path: "/repo-detached",
            branch: "old-branch",
            head: "abcdef0",
            isMain: false,
            locked: false,
            prunable: false,
            missing: false,
            dirty: false,
            unpushed: 0,
            sessionIds: [],
          },
          current: true,
          expanded: false,
          onToggle: vi.fn(),
        },
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  const header = container.querySelector("header")!;
  expect(header.textContent).toContain("Detached HEAD, 1234567");
  expect(header.textContent).not.toContain("old-branch");
  expect(header.textContent).not.toContain("This session");
  expect(await tooltipText(header.querySelector("button")!)).toContain("/repo-detached");
});

async function openBranchMenu() {
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Branch actions"]')!;
  await act(async () => toggle.click());
  await act(async () => {});
  return document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
}

/** The contextual primary action of the commit split button. */
function primaryAction() {
  return container.querySelector<HTMLButtonElement>('[data-split-part="primary"]')!;
}

async function chooseCommitOption(name: string) {
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[aria-label="Commit options"]')!.click();
  });
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')];
  const text = (item: HTMLElement) => item.textContent?.trim() ?? "";
  const item =
    items.find((candidate) => text(candidate) === name) ??
    items.find((candidate) => text(candidate).startsWith(name));
  expect(item, `menu item ${name}`).toBeDefined();
  expect(item!.disabled).toBe(false);
  await act(async () => item!.click());
  await act(async () => {});
}

describe("GitChangesPanel action feedback", () => {
  it("allows commit while an automatic fetch is still waiting on the network", async () => {
    localStorage.setItem("bycoda.gitAutoFetch", "1");
    const cwd = "/repo-background-fetch";
    const staged = changedFile("file.ts", { staged: true, unstaged: false });
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ remote: "origin", files: [staged] }));
    let finishFetch!: () => void;
    vi.mocked(gitFetch).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFetch = resolve;
        }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    await renderPanel(cwd);
    await fillCommitMessage("Commit during fetch");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(gitFetch).toHaveBeenCalledTimes(1);
    expect(primaryAction().textContent?.trim()).toBe("Commit");
    expect(primaryAction().disabled).toBe(false);
    await act(async () => primaryAction().click());
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit during fetch", false, false);
    await act(async () => {
      finishFetch();
    });
  });

  it("announces refs after an automatic fetch only when the sync state changed", async () => {
    localStorage.setItem("bycoda.gitAutoFetch", "1");
    const cwd = "/repo-quiet-fetch";
    const tracked = { remote: "origin", upstream: "origin/feature/pull" };
    vi.mocked(gitDiffIndex).mockResolvedValue(index(tracked));
    await renderPanel(cwd);
    const refsAnnounced = () =>
      vi.mocked(notifyGitChanged).mock.calls.filter(([, scope]) => scope === "refs").length;
    const reads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(gitFetch).toHaveBeenCalledTimes(1);
    // The fetch is followed by a fresh read of this checkout...
    expect(vi.mocked(gitDiffIndex).mock.calls.length).toBeGreaterThan(reads);
    // ...but a fetch that brought nothing does not clear every checkout's Git state.
    expect(refsAnnounced()).toBe(0);
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ ...tracked, behind: 3 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(gitFetch).toHaveBeenCalledTimes(2);
    expect(refsAnnounced()).toBe(1);
  });

  it("keeps commit-only and push-only one click each while changes are pending", async () => {
    const cwd = "/repo-commit-or-push";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        ahead: 2,
        files: [changedFile("file.ts", { staged: true, unstaged: false })],
      }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    vi.mocked(gitPush).mockClear().mockResolvedValue(undefined);
    await renderPanel(cwd);
    await fillCommitMessage("Commit without pushing");
    expect(primaryAction().textContent?.trim()).toBe("Commit");
    const push = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => !button.closest('[role="group"]') && button.textContent?.startsWith("Push"),
    )!;
    expect(push.disabled).toBe(false);
    await act(async () => push.click());
    expect(gitPush).toHaveBeenCalledExactlyOnceWith(cwd);
    expect(gitCommit).not.toHaveBeenCalled();
    await act(async () => primaryAction().click());
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit without pushing", false, false);
    expect(gitPush).toHaveBeenCalledTimes(1);
  });

  it("commits every change from the primary action when nothing is staged", async () => {
    const cwd = "/repo-commit-unstaged";
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("file.ts")] }));
    vi.mocked(gitStageAll).mockClear();
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    await renderPanel(cwd);
    expect(primaryAction().disabled).toBe(true);
    await fillCommitMessage("Commit everything");
    expect(primaryAction().disabled).toBe(false);
    await act(async () => primaryAction().click());
    expect(gitStageAll).toHaveBeenCalledWith(cwd);
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit everything", false, false);
  });

  describe("with a file filter", () => {
    async function filterFiles(query: string) {
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Filter changed files"]')!
          .click();
      });
      const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          query,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }

    beforeEach(() => {
      vi.mocked(gitStageAll).mockClear();
      vi.mocked(gitStageFiles).mockClear();
      vi.mocked(gitUnstageFiles).mockClear();
      vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    });

    it("stages only the shown files", async () => {
      const cwd = "/repo-filter-stage";
      vi.mocked(gitDiffIndex).mockResolvedValue(
        index({ files: [changedFile("a.ts"), changedFile("b.ts")] }),
      );
      await renderPanel(cwd);
      await filterFiles("a.ts");
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[aria-label="Stage 1 shown"]')!.click(),
      );
      expect(gitStageFiles).toHaveBeenCalledWith(cwd, ["a.ts"]);
      expect(gitStageAll).not.toHaveBeenCalled();
    });

    it("unstages only the shown files", async () => {
      const cwd = "/repo-filter-unstage";
      vi.mocked(gitDiffIndex).mockResolvedValue(
        index({
          files: [
            changedFile("a.ts", { staged: true, unstaged: false }),
            changedFile("b.ts", { staged: true, unstaged: false }),
          ],
        }),
      );
      await renderPanel(cwd);
      await filterFiles("b.ts");
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[aria-label="Unstage 1 shown"]')!.click(),
      );
      expect(gitUnstageFiles).toHaveBeenCalledWith(cwd, ["b.ts"]);
    });

    it("commits without staging the hidden files", async () => {
      const cwd = "/repo-filter-commit";
      vi.mocked(gitDiffIndex).mockResolvedValue(
        index({ files: [changedFile("a.ts"), changedFile("b.ts")] }),
      );
      await renderPanel(cwd);
      await filterFiles("a.ts");
      await fillCommitMessage("Commit shown");
      await act(async () => primaryAction().click());
      expect(gitStageAll).not.toHaveBeenCalled();
      expect(gitStageFiles).toHaveBeenCalledWith(cwd, ["a.ts"]);
      expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit shown", false, false);
    });
  });

  it("removes committed files without showing a success notification", async () => {
    const cwd = "/repo-silent-commit";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          {
            path: `${cwd}/file.ts`,
            relative: "file.ts",
            status: "modified",
            staged: true,
            unstaged: false,
            additions: 1,
            deletions: 0,
          },
        ],
      }),
    );
    vi.mocked(gitCommit).mockResolvedValueOnce(undefined);
    await renderPanel(cwd);
    await fillCommitMessage("Fix commit flow");
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Commit")!
        .click();
    });
    expect(container.querySelector("[data-file-section-title]")?.textContent).not.toBe("Staged");
    expect(container.textContent).not.toContain("Commit created");
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(container.querySelector('header [role="status"]')).toBeNull();
  });

  it("shows the new push count as soon as the commit succeeds while status reloads", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/main",
        files: [changedFile("file.ts", { staged: true, unstaged: false })],
      }),
    );
    vi.mocked(gitCommit).mockResolvedValueOnce(undefined);
    await renderPanel("/repo-commit-push-count");
    await fillCommitMessage("Update push count");
    let finishReload!: (value: GitDiffIndex) => void;
    vi.mocked(gitDiffIndex).mockImplementation(
      () => new Promise((resolve) => (finishReload = resolve)),
    );
    await act(async () => primaryAction().click());
    expect(primaryAction().textContent?.trim()).toMatch(/^Push\s*1$/);
    await act(async () =>
      finishReload(index({ remote: "origin", upstream: "origin/main", ahead: 1 })),
    );
    expect(primaryAction().textContent?.trim()).toMatch(/^Push\s*1$/);
  });

  const changed = (staged: boolean) => ({
    path: "/repo-feedback/change.ts",
    relative: "change.ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    staged,
    unstaged: !staged,
  });
  const sections = () =>
    [...container.querySelectorAll("[data-file-section-title]")]
      .map((title) => title.textContent ?? "")
      .filter((title) => title === "Staged" || title === "Unstaged");
  const statusText = () => container.querySelector('header [role="status"]')?.textContent ?? null;
  // The row's Working indicator is a polite status with hidden text, not an aria-label.
  const workingRows = () =>
    [...container.querySelectorAll('li [role="status"]')].filter(
      (status) => status.textContent === "Working",
    );

  it("moves a file to Staged Changes before git has answered", async () => {
    const cwd = "/repo-feedback";
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changed(false)] }));
    let finishStage!: () => void;
    vi.mocked(gitStageFile).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishStage = resolve)),
    );
    vi.mocked(notifyGitChanged).mockClear();
    await renderPanel(cwd);
    expect(sections()).toEqual(["Unstaged"]);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Stage Changes"]')!.click();
    });
    expect(gitStageFile).toHaveBeenCalledWith(cwd, "change.ts");
    expect(sections()).toEqual(["Staged"]);
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(statusText()).toBe("Staging…");
    expect(workingRows()).toHaveLength(1);

    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changed(true)] }));
    await act(async () => finishStage());
    await act(async () => {});
    expect(sections()).toEqual(["Staged"]);
    expect(statusText()).toBeNull();
    expect(workingRows()).toHaveLength(0);
    // One announcement, limited to this checkout's changed files.
    expect(vi.mocked(notifyGitChanged).mock.calls).toEqual([[cwd, "index"]]);
  });

  it("stages files one after another while the message stays editable and a message is generated", async () => {
    const cwd = "/repo-feedback-queue";
    const other = {
      ...changed(false),
      path: `${cwd}/other.ts`,
      relative: "other.ts",
    };
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changed(false), other] }));
    const finish: (() => void)[] = [];
    vi.mocked(gitStageFile).mockReset();
    vi.mocked(gitStageFile).mockImplementation(
      () => new Promise<void>((resolve) => finish.push(resolve)),
    );
    vi.mocked(generateCommitMessage).mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(notifyGitChanged).mockClear();
    await renderPanel(cwd);
    const stageButtons = () =>
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Stage Changes"]');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')!.click();
    });
    await act(async () => stageButtons()[0].click());
    expect(container.querySelector("textarea")?.disabled).toBe(true);
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[aria-label="Stop commit message generation"]')!
        .click();
    });
    // Staging is still running; the box is free to type in.
    expect(container.querySelector("textarea")?.disabled).toBe(false);

    await act(async () => stageButtons()[0].click());
    expect(sections()).toEqual(["Staged"]);
    // The second command waits for the first.
    expect(gitStageFile).toHaveBeenCalledTimes(1);

    await act(async () => finish[0]());
    expect(gitStageFile).toHaveBeenCalledTimes(2);
    expect(vi.mocked(notifyGitChanged)).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(statusText()).toBe("Staging…");

    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [changed(true), { ...other, staged: true, unstaged: false }],
      }),
    );
    await act(async () => finish[1]());
    await act(async () => {});
    expect(sections()).toEqual(["Staged"]);
    expect(statusText()).toBeNull();
    expect(vi.mocked(notifyGitChanged).mock.calls).toEqual([[cwd, "index"]]);
    vi.mocked(gitStageFile).mockReset();
    vi.mocked(gitStageFile).mockResolvedValue(undefined);
  });

  it("puts the file back when staging fails", async () => {
    const cwd = "/repo-feedback-failed";
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changed(false)] }));
    vi.mocked(gitStageFile).mockRejectedValueOnce(new Error("index.lock exists"));
    vi.stubGlobal("alert", vi.fn());
    await renderPanel(cwd);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Stage Changes"]')!.click();
    });
    await act(async () => {});
    expect(sections()).toEqual(["Unstaged"]);
    expect(statusText()).toBeNull();
  });

  it("names the step on the commit button while it runs", async () => {
    const cwd = "/repo-feedback-commit";
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changed(true)] }));
    let finishCommit!: () => void;
    vi.mocked(gitCommit).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishCommit = resolve)),
    );
    await renderPanel(cwd);
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setValue.call(textarea, "Fix it");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const commitButton = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
        /^(Commit|Committing…)$/.test(candidate.textContent?.trim() ?? ""),
      )!;
    expect(commitButton().textContent?.trim()).toBe("Commit");

    await act(async () => commitButton().click());
    expect(commitButton().textContent?.trim()).toBe("Committing…");
    expect(commitButton().getAttribute("aria-busy")).toBe("true");
    expect(statusText()).toBeNull();

    await act(async () => finishCommit());
    await act(async () => {});
    expect(commitButton().textContent?.trim()).toBe("Commit");
    expect(statusText()).toBeNull();
  });

  it("clears committed files as soon as the commit is made, before the push ends", async () => {
    const cwd = "/repo-feedback-push";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ files: [changed(true)], remote: "origin", upstream: "origin/x" }),
    );
    vi.mocked(gitCommit).mockResolvedValueOnce(undefined);
    let finishPush!: () => void;
    vi.mocked(gitPush).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishPush = resolve)),
    );
    await renderPanel(cwd);
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setValue.call(textarea, "Fix it");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(sections()).toEqual(["Staged"]);

    expect(primaryAction().textContent?.trim()).toBe("Commit");
    await chooseCommitOption("Commit & Push");
    await act(async () => {});

    // Still pushing, and the poll still reads the old index.
    expect(container.querySelector('button[aria-busy="true"]')?.textContent).toBe("Pushing…");
    expect(statusText()).toBeNull();
    expect(sections()).toEqual([]);
    expect(container.querySelector("textarea")?.value).toBe("");

    vi.mocked(gitDiffIndex).mockResolvedValue(index({ remote: "origin", upstream: "origin/x" }));
    await act(async () => finishPush());
    await act(async () => {});
    expect(sections()).toEqual([]);
    expect(statusText()).toBeNull();
  });
});

describe("GitChangesPanel navigation", () => {
  const cwd = "/repo-navigation";
  const changedIndex = () =>
    index({
      remote: "origin",
      upstream: "origin/feature/pull",
      files: [
        {
          path: `${cwd}/change.ts`,
          relative: "change.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          staged: true,
          unstaged: false,
        },
      ],
    });
  const click = async (label: string) => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click(),
    );
  };
  const typeMessage = async (text: string) => {
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        text,
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const status = () => container.querySelector('header [role="status"]')?.textContent;

  beforeEach(() => vi.mocked(gitDiffIndex).mockResolvedValue(changedIndex()));

  it("keeps an empty checkout's draft editable while commit and generation stay disabled", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await renderPanel(cwd);
    expect(container.querySelector("textarea")?.disabled).toBe(false);
    await typeMessage("Write before staging");
    const field = container.querySelector("textarea")!;
    await act(async () =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      ),
    );
    expect(gitCommit).not.toHaveBeenCalled();
    expect(
      container
        .querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')
        ?.getAttribute("aria-disabled"),
    ).toBe("true");
    await renderPanel("/other-empty");
    await typeMessage("Other checkout");
    await renderPanel(cwd);
    expect(container.querySelector("textarea")?.value).toBe("Write before staging");
  });

  it("keeps generation running across project switches and delivers to its original project", async () => {
    let finish!: (text: string) => void;
    vi.mocked(generateCommitMessage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel(cwd);
    await click("Generate commit message");
    const signal = vi.mocked(generateCommitMessage).mock.calls[0][2];
    await renderPanel("/other-navigation");
    expect(signal?.aborted).toBe(false);
    expect(container.querySelector('[aria-label="Stop commit message generation"]')).toBeNull();
    await typeMessage("Other draft");
    await renderPanel(cwd);
    expect(container.querySelector('[aria-label="Stop commit message generation"]')).not.toBeNull();
    await renderPanel("/other-navigation");
    await act(async () => finish("Generated for original project"));
    expect(container.querySelector("textarea")?.value).toBe("Other draft");
    await renderPanel(cwd);
    expect(container.querySelector("textarea")?.value).toBe("Generated for original project");
    expect(generateCommitMessage).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[aria-label="Stop commit message generation"]')).toBeNull();
  });

  it("allows cancellation after remount and ignores the cancelled result", async () => {
    let finish!: (text: string) => void;
    vi.mocked(generateCommitMessage)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce("Replacement");
    await renderPanel(cwd);
    await click("Generate commit message");
    const signal = vi.mocked(generateCommitMessage).mock.calls[0][2];
    await act(async () => root.render(null));
    expect(signal?.aborted).toBe(false);
    await renderPanel(cwd);
    await click("Stop commit message generation");
    expect(signal?.aborted).toBe(true);
    await click("Generate commit message");
    await act(async () => finish("Cancelled result"));
    expect(container.querySelector("textarea")?.value).toBe("Replacement");
  });

  it("restores a draft after leaving the Changes page", async () => {
    await renderPanel(cwd);
    await typeMessage("Unfinished draft");
    await act(async () => root.render(null));
    await renderPanel(cwd);
    expect(container.querySelector("textarea")?.value).toBe("Unfinished draft");
  });

  it("keeps commit and push locked across remounts and clears the original draft on completion", async () => {
    let finishCommit!: () => void;
    let finishPush!: () => void;
    vi.mocked(gitCommit).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCommit = resolve;
        }),
    );
    vi.mocked(gitPush).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPush = resolve;
        }),
    );
    await renderPanel(cwd);
    await typeMessage("Commit draft");
    expect(primaryAction().textContent?.trim()).toBe("Commit");
    await chooseCommitOption("Commit & Push");
    await renderPanel("/other-navigation");
    expect(status()).toBeUndefined();
    await typeMessage("Other draft");
    await renderPanel(cwd);
    expect(status()).toBeUndefined();
    expect(container.querySelector('button[aria-busy="true"]')?.textContent).toBe("Committing…");
    expect(container.querySelector("textarea")?.disabled).toBe(true);
    await act(async () => finishCommit());
    expect(status()).toBeUndefined();
    expect(container.querySelector('button[aria-busy="true"]')?.textContent).toBe("Pushing…");
    expect(container.querySelector("textarea")?.value).toBe("");
    await renderPanel("/other-navigation");
    await act(async () => finishPush());
    expect(container.querySelector("textarea")?.value).toBe("Other draft");
    await renderPanel(cwd);
    expect(status()).toBeUndefined();
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit draft", false, false);
    expect(gitPush).toHaveBeenCalledWith(cwd);
  });

  it("restores the pull state and releases the lock on completion without a success notice", async () => {
    let finish!: () => void;
    vi.mocked(gitPull).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel(cwd);
    const pull = await openBranchMenu();
    await act(async () => pull.click());
    await renderPanel("/other-navigation");
    await renderPanel(cwd);
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(status()).toBe("Pulling…");
    await act(async () => finish());
    expect(status()).toBeUndefined();
    expect(container.textContent).not.toContain("Pull complete");
    expect((await openBranchMenu()).disabled).toBe(false);
    expect(gitPull).toHaveBeenCalledTimes(1);
  });

  it("refreshes the remounted panel when the original commit finishes", async () => {
    const listeners = new Set<() => void>();
    vi.mocked(subscribeGitChanged).mockImplementation((listener, filter) => {
      if (filter?.cwd !== cwd) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    vi.mocked(notifyGitChanged).mockImplementation(() => {
      listeners.forEach((listener) => listener());
    });
    let finish!: () => void;
    vi.mocked(gitCommit).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel(cwd);
    await typeMessage("Commit draft");
    await chooseCommitOption("Commit");
    await renderPanel("/other-navigation");
    await renderPanel(cwd);
    expect(container.querySelector("[data-file-section-title]")?.textContent).toBe("Staged");
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ ahead: 1 }));
    await act(async () => finish());
    expect(container.querySelector("[data-file-section-title]")).toBeNull();
    expect(container.textContent).toContain("No uncommitted changes");
    expect(status()).toBeUndefined();
  });
});

describe("GitChangesPanel loading and publication recovery", () => {
  it("updates the Changes totals with the committed file list before the refresh finishes", async () => {
    const cwd = "/repo-commit-totals";
    const committedFile: GitChangedFile = {
      path: `${cwd}/committed.ts`,
      relative: "committed.ts",
      status: "modified",
      additions: 5,
      deletions: 2,
      staged: true,
      unstaged: false,
    };
    const staleTotals = { files: 1, additions: 5, deletions: 2 };
    const pendingTotals = Promise.withResolvers<typeof staleTotals>();
    const refresh = Promise.withResolvers<GitDiffIndex>();
    vi.mocked(gitDiffStats).mockImplementationOnce(() => pendingTotals.promise);
    vi.mocked(gitDiffIndex)
      .mockResolvedValueOnce(index({ files: [committedFile], additions: 5, deletions: 2 }))
      .mockReturnValue(refresh.promise);
    function ChangesTotals() {
      const [stats] = useProjectsDiffStats([cwd], true);
      return createElement("output", null, JSON.stringify(stats));
    }
    await act(async () =>
      root.render([
        createElement(ChangesTotals, { key: "totals" }),
        createElement(GitChangesPanel, {
          key: cwd,
          cwd,
          enabled: true,
          onOpenFile: vi.fn(),
          onOpenAllChanges: vi.fn(),
          onOpenCommit: vi.fn(),
        }),
      ]),
    );
    const totals = () => JSON.parse(container.querySelector("output")!.textContent!);
    expect(gitDiffStats).toHaveBeenCalledWith(cwd);
    expect(totals()).toEqual(staleTotals);
    await fillCommitMessage("Commit staged file");
    await act(async () => primaryAction().click());
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit staged file", false, false);
    expect(container.textContent).toContain("No uncommitted changes");
    expect(totals()).toEqual({ files: 0, additions: 0, deletions: 0 });

    await act(async () => pendingTotals.resolve(staleTotals));
    expect(totals()).toEqual({ files: 0, additions: 0, deletions: 0 });

    const newEdit = changedFile("new-edit.ts");
    await act(async () =>
      refresh.resolve(index({ head: "new-head", files: [newEdit], additions: 1 })),
    );
    expect(container.textContent).toContain("new-edit.ts");
    expect(totals()).toEqual({ files: 1, additions: 1, deletions: 0 });
  });

  it("does not repeat a manual refresh when the retained panel becomes visible again", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    const render = (mode: "visible" | "hidden") =>
      root.render(
        createElement(Activity, {
          mode,
          children: createElement(GitChangesPanel, {
            cwd: "/repo-retained-entry",
            enabled: true,
            onOpenFile: vi.fn(),
            onOpenAllChanges: vi.fn(),
            onOpenCommit: vi.fn(),
          }),
        }),
      );
    await act(async () => render("visible"));
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
        .click(),
    );
    const reads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => render("hidden"));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    await act(async () => render("visible"));
    expect(gitDiffIndex).toHaveBeenCalledTimes(reads);
  });

  it("reuses a full index on entry for two minutes without resetting its fetch age", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await renderPanel("/repo-entry-freshness");
    const initialReads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => root.render(null));
    await act(async () => vi.advanceTimersByTimeAsync(119_999));
    await renderPanel("/repo-entry-freshness");
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads);
    await act(async () => root.render(null));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await renderPanel("/repo-entry-freshness");
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads + 1);
  });

  it("waits three minutes between fallback checks and refreshes on return from hidden", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await renderPanel("/repo-fallback-policy");
    const initialReads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(179_999));
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads);
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads + 1);
    hidden.mockRestore();
  });

  it.each(["focusin", "pointerdown"])(
    "checks stale changes on panel %s without rereading fresh data",
    async (type) => {
      vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("before.ts")] }));
      await renderPanel(`/repo-panel-${type}`);
      const target = container.querySelector("textarea")!;
      const enter = () =>
        target.dispatchEvent(
          type === "focusin"
            ? new FocusEvent(type, { bubbles: true })
            : new Event(type, { bubbles: true }),
        );
      const reads = vi.mocked(gitDiffIndex).mock.calls.length;
      await act(async () => {
        enter();
        enter();
      });
      expect(gitDiffIndex).toHaveBeenCalledTimes(reads);
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("after.ts")] }));
      await act(async () => {
        enter();
        enter();
      });
      expect(gitDiffIndex).toHaveBeenCalledTimes(reads + 1);
      expect(container.querySelector('button[aria-label="after.ts"]')).not.toBeNull();
      expect(container.querySelector('button[aria-label="before.ts"]')).toBeNull();
      await act(async () => enter());
      expect(gitDiffIndex).toHaveBeenCalledTimes(reads + 1);
    },
  );

  it("does not refresh just for keyboard movement within the panel", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await renderPanel("/repo-panel-internal-focus");
    const reads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    await act(async () =>
      container.querySelector("textarea")!.dispatchEvent(
        new FocusEvent("focusin", {
          bubbles: true,
          relatedTarget: container.querySelector('button[aria-label="Refresh source control"]'),
        }),
      ),
    );
    expect(gitDiffIndex).toHaveBeenCalledTimes(reads);
  });

  it("joins a pending panel refresh and keeps the last good index until it finishes", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("before.ts")] }));
    await renderPanel("/repo-panel-pending-focus");
    const reads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    let finish!: (value: GitDiffIndex) => void;
    vi.mocked(gitDiffIndex).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const target = container.querySelector("textarea")!;
    await act(async () => {
      target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      target.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(gitDiffIndex).toHaveBeenCalledTimes(reads + 1);
    expect(container.querySelector('button[aria-label="before.ts"]')).not.toBeNull();
    await act(async () => finish(index({ files: [changedFile("after.ts")] })));
    expect(gitDiffIndex).toHaveBeenCalledTimes(reads + 1);
    expect(container.querySelector('button[aria-label="after.ts"]')).not.toBeNull();
  });

  it("opens View PR in the same review panel as the dock", async () => {
    const open = vi.fn();
    const cwd = "/review-pr";
    const url = "https://github.com/acme/app/pull/42";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull" }),
    );
    branchPr.mockResolvedValue({ number: 42, state: "open", title: "Review", url });
    await act(async () =>
      root.render(
        createElement(
          PullRequestOpenContext.Provider,
          { value: open },
          createElement(GitChangesPanel, {
            cwd,
            enabled: true,
            onOpenFile: vi.fn(),
            onOpenAllChanges: vi.fn(),
            onOpenCommit: vi.fn(),
          }),
        ),
      ),
    );
    expect(branchPr).toHaveBeenCalledExactlyOnceWith(cwd);
    const view = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("View PR #42"),
    );
    expect(view).toBeDefined();
    await act(async () => view!.click());
    expect(open).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("shows a browser error when no session can open the PR panel", async () => {
    const url = "https://github.com/acme/app/pull/46";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull" }),
    );
    branchPr.mockResolvedValue({ number: 46, state: "open", title: "Review", url });
    await act(async () =>
      root.render(
        createElement(
          PullRequestOpenContext.Provider,
          { value: () => false as const },
          createElement(GitChangesPanel, {
            cwd: "/no-pr-session",
            enabled: true,
            onOpenFile: vi.fn(),
            onOpenAllChanges: vi.fn(),
            onOpenCommit: vi.fn(),
          }),
        ),
      ),
    );
    vi.mocked(openUrl).mockRejectedValueOnce(new Error("Browser unavailable"));
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("View PR #46"))!
        .click(),
    );
    expect(container.textContent).toContain("Could not open the link");
  });

  it("refreshes local changes and PR status explicitly, without polling every two seconds", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ remote: "origin" }));
    await renderPanel("/repo-manual-refresh");
    const initialReads = vi.mocked(gitDiffIndex).mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads);
    expect(branchPr).toHaveBeenCalledTimes(1);
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
        .click();
    });
    expect(gitDiffIndex).toHaveBeenCalledTimes(initialReads + 1);
    expect(branchPr).toHaveBeenCalledTimes(2);
  });

  it("keeps PR failures stable during repeated focus and refs events", async () => {
    const listeners = new Set<() => void>();
    vi.mocked(subscribeGitChanged).mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ remote: "origin", aheadOfDefault: 1 }));
    vi.mocked(branchPr).mockRejectedValue(new Error("GraphQL: API rate limit already exceeded"));
    await renderPanel("/repo-pr-focus-storm");
    expect(branchPr).toHaveBeenCalledTimes(1);
    const feedback = container.textContent;
    await act(async () => {
      for (let i = 0; i < 10; i++) {
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
        listeners.forEach((listener) => listener());
      }
    });
    expect(branchPr).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe(feedback);
    expect(container.textContent).not.toContain("Checking pull request…");
  });

  it("keeps the file list and layout stable while an unchanged background read is pending", async () => {
    const current = index({ remote: "origin" });
    vi.mocked(gitDiffIndex).mockResolvedValue(current);
    await renderPanel("/repo-quiet-poll");
    const before = container.textContent;
    let finish!: (value: typeof current) => void;
    vi.mocked(gitDiffIndex).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(GIT_POLL_MS));
    expect(container.textContent).toBe(before);
    expect(container.textContent).not.toContain("Refreshing changes…");
    await act(async () => finish(current));
    expect(container.textContent).toBe(before);
  });

  it("shows PR lookup errors and waits for a successful lookup before allowing creation", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        aheadOfDefault: 1,
      }),
    );
    vi.mocked(branchPr).mockRejectedValueOnce(new Error("GitHub authentication required"));
    await renderPanel("/repo-pr-error");
    expect(container.textContent).toContain("Couldn’t check pull request");
    const create = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Create PR",
      )!;
    expect(create()).toBeUndefined();
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Retry")!
        .click(),
    );
    expect(container.textContent).not.toContain("Couldn’t check pull request");
    expect(create().disabled).toBe(false);
  });

  it("allows creation without asking an outdated Host for the branch's pull request", async () => {
    prService.supported = false;
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        aheadOfDefault: 1,
      }),
    );
    await renderPanel("/repo-pr-outdated-host");
    expect(branchPr).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Couldn’t check pull request");
    const create = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Create PR",
    );
    expect(create?.disabled).toBe(false);
  });

  it("drops the pushed count when Push finishes, before the reload answers", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull", ahead: 1 }),
    );
    await renderPanel("/repo-sync-optimistic");
    const push = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.includes("Push"),
      );
    vi.mocked(gitDiffIndex).mockImplementation(() => new Promise(() => {}));
    await act(async () => push()!.click());
    expect(gitPush).toHaveBeenCalledWith("/repo-sync-optimistic");
    expect(push()).toBeUndefined();
    expect(container.textContent).toContain("No uncommitted changes");
    expect(container.textContent).not.toContain("Loading changes…");
  });

  it("waits for a fresh branch lookup before offering creation again", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull", aheadOfDefault: 1 }),
    );
    await renderPanel("/repo-pr-refresh");
    const create = () =>
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Create PR" && !button.disabled,
      );
    expect(create()).toBe(true);
    let finish!: () => void;
    vi.mocked(branchPr).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(null);
        }),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
        .click(),
    );
    expect(create()).toBe(false);
    await act(async () => finish());
    expect(create()).toBe(true);
  });

  it("answers an explicit PR refresh with a new lookup, not one already running", async () => {
    type Pr = Awaited<ReturnType<typeof branchPr>>;
    let finishStale!: (pr: Pr) => void;
    vi.mocked(branchPr).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStale = resolve;
        }),
    );
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull", aheadOfDefault: 1 }),
    );
    await renderPanel("/repo-pr-stale-flight");
    vi.mocked(branchPr).mockResolvedValue({
      number: 7,
      state: "open",
      title: "Created meanwhile",
      url: "https://example.test/pull/7",
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
        .click(),
    );
    expect(branchPr).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("View PR #7");
    // The lookup that started before the pull request existed answers last.
    await act(async () => finishStale(null));
    await renderPanel("/other-checkout");
    await renderPanel("/repo-pr-stale-flight");
    expect(container.textContent).toContain("View PR #7");
  });

  it("ignores the previous branch’s late PR response", async () => {
    let finish!: (pr: Awaited<ReturnType<typeof branchPr>>) => void;
    vi.mocked(branchPr).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", branch: "first", aheadOfDefault: 1 }),
    );
    await renderPanel("/repo-pr-branch");
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", branch: "second", aheadOfDefault: 1 }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(GIT_POLL_MS));
    await act(async () =>
      finish({
        number: 42,
        state: "open",
        title: "Old branch PR",
        url: "https://example.test/pull/42",
      }),
    );
    expect(container.textContent).not.toContain("View PR");
    expect(container.querySelector("header")?.textContent).toContain("second");
  });

  it("requires native owner confirmation to trust only the failing repository", async () => {
    vi.mocked(gitDiffIndex).mockRejectedValue(
      new Error("fatal: detected dubious ownership in repository at '/repo-untrusted'"),
    );
    await renderPanel("/repo-untrusted");
    const trust = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Trust this repository",
    )!;
    expect(trust).toBeDefined();
    vi.mocked(ask).mockResolvedValueOnce(false);
    await act(async () => trust.click());
    expect(gitTrustRepository).not.toHaveBeenCalled();
    vi.mocked(ask).mockResolvedValueOnce(true);
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await act(async () => trust.click());
    expect(ask).toHaveBeenLastCalledWith(
      expect.stringContaining("safe.directory"),
      expect.objectContaining({
        title: expect.stringContaining("/repo-untrusted"),
        okLabel: "Trust this repository",
      }),
    );
    expect(gitTrustRepository).toHaveBeenCalledExactlyOnceWith("/repo-untrusted");
  });

  it("shows a local load error instead of indefinite loading and retries", async () => {
    vi.mocked(gitDiffIndex).mockRejectedValueOnce(new Error("Repository access denied"));
    await renderPanel("/repo-read-error");
    expect(container.textContent).toContain("Couldn’t load Git changes");
    expect(container.textContent).not.toContain("Loading changes…");
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Retry")!
        .click(),
    );
    expect(container.textContent).not.toContain("Couldn’t load Git changes");
    expect(container.textContent).toContain("No uncommitted changes");
  });

  it("finishes the full index even if the badge is stalled and ignores its late answer", async () => {
    let finish!: (value: GitDiffIndex) => void;
    vi.mocked(gitDiffFiles).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    vi.mocked(gitDiffIndex).mockResolvedValueOnce(index({ files: [changedFile("current.ts")] }));
    await renderPanel("/repo-stalled-badge");
    expect(container.textContent).toContain("current.ts");
    await act(async () => finish(index({ files: [changedFile("late.ts")] })));
    expect(container.textContent).not.toContain("late.ts");
    expect(container.textContent).toContain("current.ts");
  });

  it("shows a clean local checkout while branch information is still pending", async () => {
    vi.mocked(gitDiffFiles).mockResolvedValueOnce(index({ head: "abc" }));
    let finish!: (value: GitDiffIndex) => void;
    vi.mocked(gitDiffIndex).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel("/repo-clean-local-first");
    expect(container.textContent).toContain("No uncommitted changes");
    expect(container.textContent).not.toContain("Loading changes…");
    expect(container.textContent).not.toContain("Publish Branch");
    expect(container.textContent).not.toContain("Amend");
    expect(
      container
        .querySelector('button[aria-label="Refresh source control"]')
        ?.hasAttribute("disabled"),
    ).toBe(false);
    await act(async () => finish(index({ files: [changedFile("new.ts")] })));
    expect(container.textContent).toContain("new.ts");
    expect(container.textContent).not.toContain("No uncommitted changes");
  });

  it("shows local files before sync information without offering a premature publish", async () => {
    const files = [changedFile("local-first.ts")];
    vi.mocked(gitDiffFiles).mockResolvedValueOnce(index({ files }));
    let finish!: (value: GitDiffIndex) => void;
    vi.mocked(gitDiffIndex).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel("/repo-local-first");
    expect(container.textContent).toContain("local-first.ts");
    expect(container.textContent).not.toContain("Publish Branch");
    expect(container.textContent).not.toContain("Loading changes…");
    await act(async () => finish(index({ remote: "origin", files: [changedFile("latest.ts")] })));
    expect(container.textContent).toContain("latest.ts");
    expect(container.textContent).not.toContain("local-first.ts");
  });

  it("uses a newer badge file list when reopening a previously clean checkout", async () => {
    const cwd = "/repo-reopen-local-first";
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await renderPanel(cwd);
    expect(container.textContent).toContain("No uncommitted changes");
    await act(async () => root.render(null));
    resetGitIndexStore();
    const latest = index({ files: [changedFile("badge.ts")] });
    vi.mocked(gitDiffFiles).mockResolvedValueOnce(latest);
    await fetchGitIndex(cwd);
    let finish!: (value: GitDiffIndex) => void;
    vi.mocked(gitDiffIndex).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel(cwd);
    expect(container.textContent).toContain("badge.ts");
    await act(async () => finish(latest));
  });

  it("shows loading instead of a stale empty list while a refresh reads", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await renderPanel("/repo-slow-refresh");
    expect(container.textContent).toContain("No uncommitted changes");
    let finish!: (value: ReturnType<typeof index>) => void;
    vi.mocked(gitDiffIndex).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Refresh source control"]')!
        .click(),
    );
    const loading = () =>
      Array.from(container.querySelectorAll('[role="status"]')).some(
        (status) =>
          (status.getAttribute("aria-label") ?? status.textContent) === "Loading changes…",
      );
    expect(loading()).toBe(true);
    expect(container.textContent).not.toContain("No uncommitted changes");
    await act(async () => finish(index()));
    expect(loading()).toBe(false);
    expect(container.textContent).toContain("No uncommitted changes");
  });

  it("distinguishes a non-repository from a clean repository", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ repository: false, branch: null }));
    await renderPanel("/ordinary-folder");
    expect(container.textContent).toContain("This folder is not a Git repository");
    expect(container.textContent).not.toContain("No uncommitted changes");
    // Nothing to commit, stash or graph in a plain folder.
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).not.toContain("Stashes");
    expect(container.textContent).not.toContain("Commit");
    const initialize = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Initialize Repository",
    )!;
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    await act(async () => initialize.click());
    expect(gitInit).toHaveBeenCalledExactlyOnceWith("/ordinary-folder");
    expect(container.textContent).not.toContain("This folder is not a Git repository");
  });

  it("retries a failed push without creating another commit", async () => {
    const cwd = "/repo-push-recovery";
    vi.mocked(gitCommit).mockClear();
    vi.mocked(gitPush).mockReset();
    vi.mocked(gitPush)
      .mockRejectedValueOnce(new Error("Push authentication failed"))
      .mockResolvedValue(undefined);
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        files: [changedFile("file.ts", { staged: true, unstaged: false })],
      }),
    );
    await renderPanel(cwd);
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        "Recoverable commit",
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(primaryAction().textContent?.trim()).toBe("Commit");
    await chooseCommitOption("Commit & Push");
    expect(container.textContent).toContain("Commit created; push failed");
    expect(gitCommit).toHaveBeenCalledTimes(1);
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Retry")!
        .click(),
    );
    expect(gitCommit).toHaveBeenCalledTimes(1);
    expect(gitPush).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("Push complete");
    expect(container.textContent).not.toContain("Commit created; push failed");
  });
});

describe("GitChangesPanel pull action", () => {
  it("pulls the current branch and reloads watched files", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull" }),
    );
    await renderPanel();

    const pull = await openBranchMenu();
    expect(pull.disabled).toBe(false);

    invalidateWatchedFiles.mockClear();
    await act(async () => {
      pull.click();
      await Promise.resolve();
    });

    expect(gitPull).toHaveBeenCalledWith("/repo");
    expect(invalidateWatchedFiles).toHaveBeenCalled();
  });
});

describe("GitChangesPanel actions menu", () => {
  const menuLabels = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) =>
      item.textContent?.trim(),
    );

  it("stays available on a detached HEAD without a remote", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ branch: null }));
    await renderPanel();

    const pull = await openBranchMenu();
    expect(pull.disabled).toBe(true);
    expect(menuLabels()).toEqual([
      "Pull",
      "Push",
      "Checkout to…",
      "Fetch",
      "Commit",
      "Changes",
      "Pull, Push",
      "Branch",
      "Remote",
      "Stash",
      "Tags",
    ]);
    const checkout = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Checkout to…",
    );
    expect(checkout?.disabled).toBe(false);
  });

  it("pulls with a rebase from the Pull, Push group", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull" }),
    );
    await renderPanel();
    await openBranchMenu();

    const group = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Pull, Push",
    )!;
    await act(async () => group.click());
    await act(async () => {});
    const rebase = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Pull (Rebase)",
    )!;
    expect(rebase.disabled).toBe(false);

    await act(async () => {
      rebase.click();
      await Promise.resolve();
    });
    expect(gitPull).toHaveBeenCalledWith("/repo", true);
  });
});

describe("GitChangesPanel remote pull request", () => {
  it("keeps the created PR link when opening the browser fails", async () => {
    const cwd = "remote://machine/home/user/pr-link";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        aheadOfDefault: 1,
      }),
    );
    vi.mocked(generatePrContent).mockResolvedValue({
      base: "main",
      head: "feature/pull",
      title: "Fix link",
      body: "1 file changed",
    });
    vi.mocked(gitPrCreate).mockClear().mockResolvedValue("https://example.test/pull/43");
    vi.mocked(openUrl).mockRejectedValueOnce(new Error("Browser unavailable"));
    await renderPanel(cwd);
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Create PR")!
        .click(),
    );
    expect(container.textContent).toContain("Pull request created; couldn’t open the link");
    expect(container.textContent).toContain("Open pull request");
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Open pull request")!
        .click(),
    );
    expect(gitPrCreate).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenLastCalledWith("https://example.test/pull/43");
  });

  it("stops on a failed description and publishes the commit summary only after an explicit choice", async () => {
    const cwd = "remote://machine/home/user/pr-fallback";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull", aheadOfDefault: 1 }),
    );
    vi.mocked(generatePrContent).mockRejectedValueOnce(
      new PrGenerationError(new Error("401 for owner@example.com")),
    );
    vi.mocked(prContentFromCommits).mockResolvedValue({
      base: "main",
      head: "feature/pull",
      title: "First change",
      body: "First change\nSecond",
    });
    vi.mocked(gitPrCreate).mockClear().mockResolvedValue("https://example.test/pull/44");
    await renderPanel(cwd);
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Create PR")!
        .click(),
    );
    expect(container.textContent).toContain("Couldn’t create pull request");
    expect(container.textContent).not.toContain("owner@example.com");
    expect(gitPrCreate).not.toHaveBeenCalled();

    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Create with commit summary")!
        .click(),
    );
    expect(gitPrCreate).toHaveBeenCalledWith(
      cwd,
      "First change",
      "First change\nSecond",
      "main",
      "feature/pull",
    );
  });

  it("offers the commit summary immediately when Commit, Push & Create PR fails PR generation", async () => {
    const cwd = "remote://machine/home/user/commit-push-pr-fallback";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        files: [changedFile("src/app.ts", { staged: true, unstaged: false })],
      }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    vi.mocked(gitPush).mockClear().mockResolvedValue(undefined);
    vi.mocked(generatePrContent).mockRejectedValueOnce(
      new PrGenerationError(new Error("401 for owner@example.com")),
    );
    vi.mocked(prContentFromCommits).mockResolvedValue({
      base: "main",
      head: "feature/pull",
      title: "Ship fix",
      body: "Ship fix\nDetails",
    });
    vi.mocked(gitPrCreate).mockClear().mockResolvedValue("https://example.test/pull/45");
    await renderPanel(cwd);
    await fillCommitMessage("Ship fix");

    await chooseCommitOption("Commit, Push & Create PR");

    expect(container.textContent).toContain("Commit pushed; pull request creation failed");
    expect(container.textContent).not.toContain("owner@example.com");
    expect(gitCommit).toHaveBeenCalledTimes(1);
    expect(gitPush).toHaveBeenCalledTimes(1);
    expect(gitPrCreate).not.toHaveBeenCalled();

    const detailsButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Details",
    );
    expect(detailsButton).toBeDefined();
    await act(async () => detailsButton!.click());
    expect(document.querySelector("pre")?.textContent).toContain(
      "The pull request description couldn’t be generated. Retry, choose another model, or create it from the commit summary.",
    );
    expect(document.querySelector("pre")?.textContent).not.toContain("owner@example.com");

    const alternate = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Create with commit summary",
    );
    expect(alternate).toBeDefined();
    await act(async () => alternate!.click());

    expect(gitCommit).toHaveBeenCalledTimes(1);
    expect(gitPush).toHaveBeenCalledTimes(1);
    expect(gitPrCreate).toHaveBeenCalledTimes(1);
    expect(gitPrCreate).toHaveBeenCalledWith(
      cwd,
      "Ship fix",
      "Ship fix\nDetails",
      "main",
      "feature/pull",
    );
  });

  it("creates it from Host-generated content through the shared generation facade", async () => {
    const cwd = "remote://machine/home/user/repo";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        ahead: 1,
        aheadOfDefault: 1,
      }),
    );
    vi.mocked(generatePrContent).mockResolvedValue({
      base: "main",
      head: "feature/pull",
      title: "Fix remote flow",
      body: "## Changes\n\n2 files changed, 4 insertions(+)",
    });
    vi.mocked(gitPrCreate).mockResolvedValue("https://example.test/pull/42");
    await renderPanel(cwd);

    // An unpushed commit leads with Push; Create PR stays one menu choice away.
    expect(primaryAction().textContent?.trim()).toContain("Push");
    await chooseCommitOption("Create PR");

    expect(gitPush).toHaveBeenCalledWith(cwd);
    expect(gitRangeContext).not.toHaveBeenCalled();
    expect(generatePrContent).toHaveBeenCalledWith(
      cwd,
      undefined,
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
    expect(gitPrCreate).toHaveBeenCalledWith(
      cwd,
      "Fix remote flow",
      expect.stringContaining("## Changes\n\n2 files changed"),
      "main",
      "feature/pull",
    );
    expect(openUrl).toHaveBeenCalledWith("https://example.test/pull/42");
  });

  // Issue #1369: leaving the panel stops the provider call instead of letting it run on.
  it("aborts a running PR description when the panel unmounts", async () => {
    const cwd = "remote://machine/home/user/pr-abort";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ remote: "origin", upstream: "origin/feature/pull", aheadOfDefault: 1 }),
    );
    let signal: AbortSignal | undefined;
    vi.mocked(generatePrContent).mockImplementationOnce(
      (...args: Parameters<typeof generatePrContent>) =>
        new Promise((_resolve, reject) => {
          signal = args[4];
          signal?.addEventListener("abort", () => reject(signal?.reason));
        }),
    );
    vi.mocked(gitPrCreate).mockClear();
    await renderPanel(cwd);
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Create PR")!
        .click();
    });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await act(async () => root.unmount());

    expect(signal?.aborted).toBe(true);
    expect(gitPrCreate).not.toHaveBeenCalled();
  });
});

function changedFile(relative: string, overrides: Partial<GitChangedFile> = {}): GitChangedFile {
  return {
    path: `/repo/${relative}`,
    relative,
    status: "modified",
    additions: 1,
    deletions: 0,
    staged: false,
    unstaged: true,
    ...overrides,
  };
}

async function showTree() {
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="View as Tree"]');
  if (toggle) await act(async () => toggle.click());
  let collapsed: HTMLButtonElement | null;
  while (
    (collapsed = container.querySelector<HTMLButtonElement>(
      '[role="grid"] [role="row"] button[aria-expanded="false"]:not([aria-haspopup])',
    ))
  ) {
    const folder = collapsed;
    await act(async () => folder.click());
  }
}

describe("GitChangesPanel folder actions", () => {
  it.each(["/repo", "remote://machine/home/user/repo"])(
    "stages a collapsed folder in one operation for %s",
    async (cwd) => {
      const files = [
        changedFile("src/app.ts", { path: `${cwd}/src/app.ts` }),
        changedFile("src/nested/new.ts", {
          path: `${cwd}/src/nested/new.ts`,
          status: "untracked",
        }),
        changedFile("src-other/other.ts"),
        changedFile("docs/ready.md", { staged: true, unstaged: false }),
      ];
      vi.mocked(gitDiffIndex).mockResolvedValue(index({ files }));
      await renderPanel(cwd);
      await showTree();
      const folder = folderToggle("src")!;
      await act(async () => folder.click());
      expect(folder.getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelector('button[aria-label="src/app.ts"]')).toBeNull();

      invalidateWatchedFiles.mockClear();
      vi.mocked(notifyGitChanged).mockClear();
      const reads = vi.mocked(gitDiffIndex).mock.calls.length;
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[aria-label="Stage Changes in src"]')!.click();
      });

      expect(gitStageFile).toHaveBeenCalledExactlyOnceWith(cwd, "src");
      expect(gitUnstageFile).not.toHaveBeenCalled();
      expect(invalidateWatchedFiles).toHaveBeenCalledWith([
        `${cwd}/src/app.ts`,
        `${cwd}/src/nested/new.ts`,
      ]);
      expect(notifyGitChanged).toHaveBeenCalled();
      expect(vi.mocked(gitDiffIndex).mock.calls.length).toBeGreaterThan(reads);
      expect(folder.getAttribute("aria-expanded")).toBe("false");
    },
  );

  it("stages a nested folder without toggling it or including its siblings", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          changedFile("src/app.ts"),
          changedFile("src/nested/one.ts"),
          changedFile("src/nested/deeper/two.ts"),
          changedFile("src/nested-other/three.ts"),
        ],
      }),
    );
    await renderPanel();
    await showTree();
    const folder = folderToggle("src/nested")!;
    invalidateWatchedFiles.mockClear();
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[aria-label="Stage Changes in src/nested"]')!
        .click();
    });

    expect(gitStageFile).toHaveBeenCalledExactlyOnceWith("/repo", "src/nested");
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(invalidateWatchedFiles).toHaveBeenCalledWith([
      "/repo/src/nested/one.ts",
      "/repo/src/nested/deeper/two.ts",
    ]);
  });

  it("unstages the staged folder including files that also have unstaged changes", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          changedFile("src/app.ts", { staged: true, unstaged: false }),
          changedFile("src/nested/partial.ts", { staged: true }),
          changedFile("docs/readme.md", { staged: true, unstaged: false }),
        ],
      }),
    );
    await renderPanel();
    await showTree();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Unstage Changes in src"]')!.click();
    });

    expect(gitUnstageFile).toHaveBeenCalledExactlyOnceWith("/repo", "src");
    expect(gitStageFile).not.toHaveBeenCalled();
  });

  it("disables folder and file mutations while a folder action is running", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [changedFile("src/app.ts"), changedFile("docs/readme.md")],
      }),
    );
    let finish!: () => void;
    vi.mocked(gitStageFile).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await renderPanel();
    await showTree();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Stage Changes in src"]')!.click();
    });
    const actions = [
      ...container.querySelectorAll<HTMLButtonElement>(
        'button[aria-label^="Stage Changes"], button[aria-label="Discard Changes"]',
      ),
    ];
    // Preserve the action slots while the pending folder mutation disables them.
    expect(actions).toHaveLength(6);
    expect(actions.every((action) => action.disabled)).toBe(true);
    const fileRows = [
      ...container.querySelectorAll<HTMLElement>('[role="row"]:not([data-git-row^="dir:"])'),
    ];
    expect(fileRows).toHaveLength(2);
    for (const row of fileRows) {
      expect(row.querySelector('[role="status"]')?.textContent).toBe("Working");
      expect(
        row.querySelector<HTMLButtonElement>(
          'button[aria-label^="Stage"], button[aria-label^="Unstage"]',
        )?.disabled,
      ).toBe(true);
    }
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Stage Changes in docs"]')!.click();
    });
    expect(gitStageFile).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(actions.every((action) => !action.disabled)).toBe(true);
  });

  it("reports errors and enables folder actions again", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files: [changedFile("src/app.ts")] }));
    vi.mocked(gitStageFile).mockRejectedValueOnce(new Error("Git index is locked"));
    await renderPanel();
    await showTree();
    invalidateWatchedFiles.mockClear();
    const stage = container.querySelector<HTMLButtonElement>(
      '[aria-label="Stage Changes in src"]',
    )!;
    await act(async () => stage.click());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t stage changes",
    );
    await act(async () => {
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Details")!
        .click();
    });
    expect(document.querySelector('[role="dialog"] pre')?.textContent).toBe("Git index is locked");
    expect(stage.disabled).toBe(false);
    expect(notifyGitChanged).toHaveBeenCalled();
    alert.mockRestore();
  });
});

describe("Git changed file multiple selection", () => {
  const fileRow = (relative: string) =>
    container.querySelector<HTMLButtonElement>(`button[data-git-file][aria-label="${relative}"]`)!;
  async function click(relative: string, modifiers: MouseEventInit = {}) {
    await act(async () =>
      fileRow(relative).dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifiers })),
    );
  }
  async function press(relative: string, init: KeyboardEventInit) {
    await act(async () =>
      fileRow(relative).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })),
    );
  }
  function selected() {
    return [
      ...container.querySelectorAll<HTMLElement>(
        '[role="row"][aria-selected="true"] [data-git-file]',
      ),
    ].map((row) => row.getAttribute("aria-label"));
  }
  it.each(["list", "tree"] as const)(
    "keeps focus and previews files during unmodified keyboard navigation in %s view",
    async (view) => {
      const onOpenFile = vi.fn();
      await act(async () =>
        root.render(
          createElement(
            "ul",
            null,
            createElement(ChangeList, {
              files: [changedFile("src/a.ts"), changedFile("src/b.ts"), changedFile("src/c.ts")],
              view,
              kind: "staged",
              busy: null,
              onOpenFile,
              onAction: vi.fn(),
              onFolderAction: vi.fn(),
            }),
          ),
        ),
      );
      await click("src/a.ts");
      expect(document.activeElement).toBe(fileRow("src/a.ts"));
      await press("src/a.ts", { key: "ArrowDown" });
      expect(document.activeElement).toBe(fileRow("src/b.ts"));
      expect(selected()).toEqual(["src/b.ts"]);
      expect(onOpenFile).toHaveBeenLastCalledWith("/repo/src/b.ts", "staged");
      await press("src/b.ts", { key: "End" });
      expect(document.activeElement).toBe(fileRow("src/c.ts"));
      expect(onOpenFile).toHaveBeenLastCalledWith("/repo/src/c.ts", "staged");
      await press("src/c.ts", { key: "ArrowUp" });
      await press("src/b.ts", { key: "Home" });
      if (view === "tree") {
        const folder = folderToggle("src")!;
        expect(document.activeElement).toBe(folder);
        expect(onOpenFile).toHaveBeenLastCalledWith("/repo/src/b.ts", "staged");
        await act(async () =>
          folder.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
        );
      }
      expect(document.activeElement).toBe(fileRow("src/a.ts"));
      expect(onOpenFile).toHaveBeenLastCalledWith("/repo/src/a.ts", "staged");
      onOpenFile.mockClear();
      await press("src/a.ts", { key: "ArrowDown", ctrlKey: true });
      expect(document.activeElement).toBe(fileRow("src/b.ts"));
      expect(selected()).toEqual(["src/a.ts"]);
      await press("src/b.ts", { key: "ArrowDown", shiftKey: true });
      expect(selected()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
      expect(onOpenFile).not.toHaveBeenCalled();
      await press("src/c.ts", { key: "Enter" });
      expect(onOpenFile).toHaveBeenCalledWith("/repo/src/c.ts", "staged", true);
    },
  );
  async function menuAction(relative: string, label: string) {
    await act(async () =>
      fileRow(relative).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((button) => button.textContent === label)!
        .click(),
    );
  }
  it.each(["list", "tree"] as const)(
    "supports Ctrl, Shift, keyboard ranges and contextual batches in %s view",
    async (view) => {
      const onOpenFile = vi.fn();
      const onAction = vi.fn();
      const files = [changedFile("src/a.ts"), changedFile("src/b.ts"), changedFile("src/c.ts")];
      await act(async () =>
        root.render(
          createElement(
            "ul",
            null,
            createElement(ChangeList, {
              files,
              view,
              kind: "unstaged",
              busy: null,
              onOpenFile,
              onAction,
              onFolderAction: vi.fn(),
            }),
          ),
        ),
      );
      // Earlier folder-action cases may leave the remembered tree folder closed.
      const folder = folderToggle("src");
      if (folder?.getAttribute("aria-expanded") === "false") await act(async () => folder.click());
      await click("src/a.ts");
      onOpenFile.mockClear();
      await click("src/c.ts", { ctrlKey: true });
      expect(selected()).toEqual(["src/a.ts", "src/c.ts"]);
      expect(onOpenFile).not.toHaveBeenCalled();
      await click("src/a.ts", { metaKey: true });
      expect(selected()).toEqual(["src/c.ts"]);
      await click("src/a.ts", { shiftKey: true });
      expect(selected()).toEqual(["src/a.ts"]);
      await click("src/c.ts", { shiftKey: true });
      expect(selected()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
      await press("src/c.ts", { key: "ArrowUp", shiftKey: true });
      expect(selected()).toEqual(["src/a.ts", "src/b.ts"]);
      await menuAction("src/a.ts", "Stage Changes");
      expect(onAction.mock.calls.map(([file, action]) => [file.relative, action])).toEqual([
        ["src/a.ts", "stage"],
        ["src/b.ts", "stage"],
      ]);
      await menuAction("src/c.ts", "View Changes");
      expect(selected()).toEqual(["src/c.ts"]);
      expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/repo/src/c.ts", "unstaged");
      await press("src/c.ts", { key: "a", ctrlKey: true });
      expect(selected()).toHaveLength(3);
      await press("src/c.ts", { key: "Enter" });
      expect(onOpenFile).toHaveBeenCalledWith("/repo/src/a.ts", "unstaged", true);
    },
  );
  it("stages a selected subset in one command with one reload and combined optimistic state", async () => {
    const files = [changedFile("a.ts"), changedFile("b.ts"), changedFile("c.ts")];
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files }));
    const finish: (() => void)[] = [];
    vi.mocked(gitStageFiles).mockImplementation(
      () => new Promise<void>((resolve) => finish.push(resolve)),
    );
    await renderPanel();
    await click("a.ts");
    await click("b.ts", { ctrlKey: true });
    vi.mocked(notifyGitChanged).mockClear();
    await menuAction("a.ts", "Stage Changes");
    expect(gitStageFiles).toHaveBeenCalledExactlyOnceWith("/repo", ["a.ts", "b.ts"]);
    const staged = container.querySelector('[role="grid"][aria-label="Staged Changes"]')!;
    expect(staged.querySelectorAll("[data-git-file]")).toHaveLength(2);
    expect(container.querySelector('[role="grid"][aria-label="Changes"]')!.textContent).toContain(
      "c.ts",
    );
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: files.map((file) =>
          file.relative === "c.ts" ? file : { ...file, staged: true, unstaged: false },
        ),
      }),
    );
    await act(async () => finish[0]());
    expect(notifyGitChanged).toHaveBeenCalledExactlyOnceWith("/repo", "index");
    expect(gitStageFile).not.toHaveBeenCalled();
    expect(gitStageFiles).toHaveBeenCalledTimes(1);
  });
  it("unstages only selected staged files", async () => {
    const files = ["a.ts", "b.ts", "c.ts"].map((relative) =>
      changedFile(relative, { staged: true, unstaged: false }),
    );
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ files }));
    await renderPanel();
    await click("a.ts");
    await click("c.ts", { ctrlKey: true });
    await menuAction("c.ts", "Unstage Changes");
    expect(gitUnstageFiles).toHaveBeenCalledExactlyOnceWith("/repo", ["a.ts", "c.ts"]);
    expect(gitUnstageFile).not.toHaveBeenCalled();
  });
  it("restores the selection after a batch fails and permits a retry", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({ files: [changedFile("a.ts"), changedFile("b.ts"), changedFile("c.ts")] }),
    );
    vi.mocked(gitStageFiles).mockRejectedValueOnce(new Error("index.lock exists"));
    await renderPanel();
    await click("a.ts");
    await click("b.ts", { ctrlKey: true });
    await menuAction("a.ts", "Stage Changes");
    await act(async () => {});
    const changes = container.querySelector('[role="grid"][aria-label="Changes"]')!;
    expect(changes.querySelectorAll("[data-git-file]")).toHaveLength(3);
    await click("a.ts");
    await click("b.ts", { ctrlKey: true });
    await menuAction("a.ts", "Stage Changes");
    expect(gitStageFiles).toHaveBeenCalledTimes(2);
    expect(gitStageFile).not.toHaveBeenCalled();
  });
  it.each(["menu", "inline"] as const)(
    "asks once before discarding a subset via %s and respects cancellation",
    async (source) => {
      vi.mocked(gitDiffIndex).mockResolvedValue(
        index({ files: [changedFile("a.ts"), changedFile("b.ts"), changedFile("c.ts")] }),
      );
      await renderPanel();
      await click("a.ts");
      await click("c.ts", { ctrlKey: true });
      const discard = async (relative: string) => {
        if (source === "menu") return menuAction(relative, "Discard Changes");
        const row = container
          .querySelector(`[data-git-file="/repo/${relative}"]`)!
          .closest('[role="row"]')!;
        await act(async () =>
          row.querySelector<HTMLButtonElement>('button[aria-label="Discard Changes"]')!.click(),
        );
      };
      vi.mocked(ask).mockResolvedValueOnce(false);
      await discard("a.ts");
      expect(ask).toHaveBeenCalledTimes(1);
      expect(gitDiscardFile).not.toHaveBeenCalled();
      expect(gitDiscardFiles).not.toHaveBeenCalled();
      await discard("c.ts");
      expect(ask).toHaveBeenCalledTimes(2);
      expect(gitDiscardFiles).toHaveBeenCalledExactlyOnceWith("/repo", ["a.ts", "c.ts"]);
      expect(gitDiscardFile).not.toHaveBeenCalled();
    },
  );
});

it("keeps a collapsed repository summary but stops index polls until expanded", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.mocked(gitDiffIndex).mockResolvedValue(index());
  const render = (expanded: boolean) =>
    root.render(
      createElement(GitChangesPanel, {
        cwd: "/closed-poll-test",
        enabled: true,
        embedded: true,
        repository: { name: "closed", expanded, onToggle: vi.fn() },
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    );
  try {
    await act(async () => render(false));
    const initial = vi.mocked(gitDiffIndex).mock.calls.length;
    expect(initial).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GIT_POLL_MS * 3);
      window.dispatchEvent(new Event("focus"));
    });
    expect(vi.mocked(gitDiffIndex).mock.calls).toHaveLength(initial);
    await act(async () => render(true));
    expect(vi.mocked(gitDiffIndex).mock.calls.length).toBeGreaterThan(initial);
  } finally {
    vi.useRealTimers();
  }
});
it("keeps Amend reachable while the empty primary commit action is disabled, without committing on selection", async () => {
  const cwd = "/amend-empty-message";
  vi.mocked(gitDiffIndex).mockResolvedValue(index({ headPushed: false }));
  await renderPanel(cwd);
  const main = container.querySelector<HTMLButtonElement>(
    '[role="group"][aria-label="Commit"] > button',
  )!;
  expect(main.disabled).toBe(true);
  const options = container.querySelector<HTMLButtonElement>('[aria-label="Commit options"]')!;
  expect(options.disabled).toBe(false);
  await act(async () => options.click());
  const amend = document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!;
  expect(amend.textContent).toContain("Amend Last Commit");
  expect(amend.disabled).toBe(false);
  await act(async () => amend.click());
  expect(container.querySelector('[role="group"][aria-label="Amend Commit"]')).not.toBeNull();
  expect(gitCommit).not.toHaveBeenCalled();
});

it.each(["Keep my new draft", "  "])(
  "preserves the commit draft %j typed while the amend lookup is pending",
  async (draft) => {
    let finish!: (message: string) => void;
    vi.mocked(gitHeadMessage).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    vi.mocked(gitDiffIndex).mockResolvedValue(index({ headPushed: false }));
    await renderPanel("/amend-pending-draft");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Commit options"]')!.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!.click();
    });
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        draft,
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(textarea.value).toBe(draft);
    await act(async () => finish("Previous HEAD commit message"));
    expect(textarea.value).toBe(draft);
    expect(container.querySelector('[role="group"][aria-label="Amend Commit"]')).not.toBeNull();
    expect(gitCommit).not.toHaveBeenCalled();
  },
);

describe("GitChangesPanel submodule pointer commits", () => {
  async function renderWithSubmodules(cwd: string, paths = ["child"]) {
    act(() =>
      root.render(
        createElement(GitChangesPanel, {
          key: cwd,
          cwd,
          enabled: true,
          submodules: { paths, onPointers: vi.fn() },
          onOpenFile: vi.fn(),
          onOpenAllChanges: vi.fn(),
          onOpenCommit: vi.fn(),
        }),
      ),
    );
    await act(async () => {});
  }

  it.each(["button", "shortcut", "menu"] as const)(
    "commits only a staged submodule pointer via %s without staging unrelated unstaged files",
    async (trigger) => {
      const cwd = `/repo-submodule-staged-${trigger}`;
      vi.mocked(gitDiffIndex).mockResolvedValue(
        index({
          files: [
            changedFile("child", { path: `${cwd}/child`, staged: true, unstaged: false }),
            changedFile("unrelated.ts", { path: `${cwd}/unrelated.ts` }),
            changedFile("untracked.ts", {
              path: `${cwd}/untracked.ts`,
              status: "untracked",
            }),
          ],
        }),
      );
      vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
      await renderWithSubmodules(cwd);
      await fillCommitMessage("Update child submodule");

      if (trigger === "button") {
        await act(async () => primaryAction().click());
      } else if (trigger === "shortcut") {
        const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
        await act(async () => {
          textarea.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
          );
        });
      } else {
        await openBranchMenu();
        const commitGroup = [
          ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
        ].find((button) => button.textContent?.trim() === "Commit")!;
        await act(async () => commitGroup.click());
        await act(async () => {});
        const submenu = [...document.querySelectorAll('[role="menu"]')].at(-1)!;
        const smartCommit = [
          ...submenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
        ].find((button) => button.textContent?.trim() === "Commit")!;
        expect(smartCommit.disabled).toBe(false);
        await act(async () => smartCommit.click());
      }

      expect(gitStageAll).not.toHaveBeenCalled();
      expect(gitStageFiles).not.toHaveBeenCalled();
      expect(gitCommit).toHaveBeenCalledWith(cwd, "Update child submodule", false, false);
    },
  );

  it("does not stage filtered unstaged files when a submodule pointer is already staged", async () => {
    const cwd = "/repo-submodule-filtered";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          changedFile("child", { path: `${cwd}/child`, staged: true, unstaged: false }),
          changedFile("unrelated.ts", { path: `${cwd}/unrelated.ts` }),
        ],
      }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    await renderWithSubmodules(cwd);

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Filter changed files"]')!
        .click();
    });
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "unrelated",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    await fillCommitMessage("Commit staged pointer only");
    await act(async () => primaryAction().click());

    expect(gitStageAll).not.toHaveBeenCalled();
    expect(gitStageFiles).not.toHaveBeenCalled();
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit staged pointer only", false, false);
  });

  it("enables Commit, Commit & Push, and Mod+Enter when a staged submodule pointer is the only change", async () => {
    const cwd = "/repo-submodule-only-staged";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        remote: "origin",
        upstream: "origin/feature/pull",
        aheadOfDefault: 1,
        files: [changedFile("child", { path: `${cwd}/child`, staged: true, unstaged: false })],
      }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    await renderWithSubmodules(cwd);

    expect(primaryAction().textContent?.trim()).toBe("Commit");
    expect(primaryAction().disabled).toBe(true);
    await fillCommitMessage("Bump child");
    expect(primaryAction().disabled).toBe(false);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Commit options"]')!.click();
    });
    const commitPush = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Commit & Push",
    )!;
    expect(commitPush.disabled).toBe(false);
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
      );
    });

    expect(gitStageAll).not.toHaveBeenCalled();
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Bump child", false, false);
  });

  it("enables Commit and stages all when an unstaged submodule pointer is the only change", async () => {
    const cwd = "/repo-submodule-only-unstaged";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [changedFile("child", { path: `${cwd}/child`, staged: false, unstaged: true })],
      }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    await renderWithSubmodules(cwd);

    await fillCommitMessage("Bump unstaged child");
    expect(primaryAction().textContent?.trim()).toBe("Commit");
    expect(primaryAction().disabled).toBe(false);

    await act(async () => primaryAction().click());

    expect(gitStageAll).toHaveBeenCalledExactlyOnceWith(cwd);
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Bump unstaged child", false, false);
  });

  it("discards an unstaged submodule pointer from header Discard All Changes", async () => {
    const cwd = "/repo-submodule-discard-all";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [changedFile("child", { path: `${cwd}/child`, staged: false, unstaged: true })],
      }),
    );
    await renderWithSubmodules(cwd);

    await openBranchMenu();
    const changesGroup = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.trim() === "Changes")!;
    await act(async () => changesGroup.click());
    await act(async () => {});
    const discardAll = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Discard All Changes",
    )!;
    expect(discardAll.disabled).toBe(false);
    await act(async () => discardAll.click());

    expect(ask).toHaveBeenCalledTimes(1);
    expect(gitDiscardAll).toHaveBeenCalledExactlyOnceWith(cwd);
  });

  it("still stages all on explicit Commit All when a submodule pointer is staged", async () => {
    const cwd = "/repo-submodule-commit-all";
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          changedFile("child", { path: `${cwd}/child`, staged: true, unstaged: false }),
          changedFile("other.ts", { path: `${cwd}/other.ts` }),
        ],
      }),
    );
    vi.mocked(gitCommit).mockClear().mockResolvedValue(undefined);
    await renderWithSubmodules(cwd);
    await fillCommitMessage("Commit everything");

    await openBranchMenu();
    const commitGroup = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Commit",
    )!;
    await act(async () => commitGroup.click());
    await act(async () => {});
    const commitAll = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Commit All",
    )!;
    await act(async () => commitAll.click());

    expect(gitStageAll).toHaveBeenCalledExactlyOnceWith(cwd);
    expect(gitCommit).toHaveBeenCalledWith(cwd, "Commit everything", false, false);
  });
});

describe("GitChangesPanel Drop All Stashes", () => {
  it("re-lists stashes before confirming Drop All Stashes and sends the reviewed SHAs", async () => {
    const first = "a".repeat(40);
    const second = "b".repeat(40);
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    vi.mocked(gitStashList).mockResolvedValue([
      { index: 0, sha: first, message: "First", timestamp: 1 },
    ]);
    vi.mocked(gitStashClear).mockClear().mockResolvedValue(undefined);
    vi.mocked(ask).mockClear().mockResolvedValueOnce(true);

    await renderPanel();
    await openBranchMenu();
    const stashGroup = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Stash",
    )!;
    await act(async () => stashGroup.click());
    await act(async () => {});
    const dropAll = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Drop All Stashes…",
    )!;
    expect(dropAll.disabled).toBe(false);

    // Another Git client pushes a new stash after the menu opened, before confirmation.
    vi.mocked(gitStashList).mockResolvedValue([
      { index: 0, sha: second, message: "Second", timestamp: 2 },
      { index: 1, sha: first, message: "First", timestamp: 1 },
    ]);
    await act(async () => dropAll.click());

    expect(ask).toHaveBeenCalledExactlyOnceWith("The stashed changes are lost.", {
      title: "Drop all 2 stashes?",
      okLabel: "Drop all stashes",
    });
    expect(gitStashClear).toHaveBeenCalledExactlyOnceWith("/repo", [second, first]);
  });

  it("stops without prompting when Drop All Stashes re-list fails or becomes empty", async () => {
    const first = "a".repeat(40);
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    vi.mocked(gitStashList).mockResolvedValue([
      { index: 0, sha: first, message: "First", timestamp: 1 },
    ]);
    vi.mocked(gitStashClear).mockClear();
    vi.mocked(ask).mockClear();

    await renderPanel();
    await openBranchMenu();
    const stashGroup = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Stash",
    )!;
    await act(async () => stashGroup.click());
    await act(async () => {});
    const dropAll = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Drop All Stashes…",
    )!;
    expect(dropAll.disabled).toBe(false);

    vi.mocked(gitStashList).mockResolvedValueOnce([]);
    await act(async () => dropAll.click());

    expect(ask).not.toHaveBeenCalled();
    expect(gitStashClear).not.toHaveBeenCalled();

    vi.mocked(gitStashList).mockResolvedValue([
      { index: 0, sha: first, message: "First", timestamp: 1 },
    ]);
    await openBranchMenu();
    const stashGroupAgain = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.trim() === "Stash")!;
    await act(async () => stashGroupAgain.click());
    await act(async () => {});
    const dropAllAgain = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.trim() === "Drop All Stashes…")!;
    expect(dropAllAgain.disabled).toBe(false);

    vi.mocked(gitStashList).mockRejectedValueOnce(new Error("permission denied"));
    await act(async () => dropAllAgain.click());

    expect(ask).not.toHaveBeenCalled();
    expect(gitStashClear).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Couldn’t load Git options");
  });

  it("blocks Drop All Stashes on a Host with only git.actions and no git.stash.clearSnapshot", async () => {
    const first = "d".repeat(40);
    const remoteCwd = remotePath("env-old-stash-clear", "/repo");
    recordRemoteCapabilities("env-old-stash-clear", [GIT_ACTIONS]);
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    vi.mocked(gitStashList).mockResolvedValue([
      { index: 0, sha: first, message: "First", timestamp: 1 },
    ]);
    vi.mocked(gitStashClear).mockClear();
    vi.mocked(ask).mockClear();

    await renderPanel(remoteCwd);
    await openBranchMenu();
    const stashGroup = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Stash",
    )!;
    await act(async () => stashGroup.click());
    await act(async () => {});
    const dropAll = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.includes("Drop All Stashes…"),
    )!;
    expect(dropAll).toBeDefined();
    expect(dropAll.disabled).toBe(true);
    expect(dropAll.textContent).toContain("Update bycoda in Settings → Devices & sharing");

    await act(async () => dropAll.click());
    expect(ask).not.toHaveBeenCalled();
    expect(gitStashClear).not.toHaveBeenCalled();

    // Upgrading the Host with git.stash.clearSnapshot re-enables snapshot-checked clearing.
    recordRemoteCapabilities("env-old-stash-clear", [GIT_ACTIONS, GIT_STASH_CLEAR_SNAPSHOT]);
    await act(async () => {});
    const dropAllEnabled = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Drop All Stashes…"))!;
    expect(dropAllEnabled.disabled).toBe(false);
    vi.mocked(ask).mockResolvedValueOnce(true);
    await act(async () => dropAllEnabled.click());
    expect(gitStashClear).toHaveBeenCalledExactlyOnceWith(remoteCwd, [first]);
  });

  it("translates header menu, picker, and row context menu labels after switching to Turkish", async () => {
    const previous = getDomainLanguagePreference("git");
    const sha = "c".repeat(40);
    vi.mocked(gitDiffIndex).mockResolvedValue(
      index({
        files: [
          changedFile("unstaged.ts", { staged: false, unstaged: true }),
          changedFile("staged.ts", { staged: true, unstaged: false }),
        ],
      }),
    );
    vi.mocked(gitStashList).mockResolvedValue([{ index: 0, sha, message: "WIP", timestamp: 1 }]);
    vi.mocked(gitBranches).mockResolvedValue({
      current: "main",
      detached: false,
      branches: [
        { name: "main", current: true, remote: null },
        { name: "feature", current: false, remote: "origin" },
      ],
    });
    await renderPanel();
    await act(async () => {
      await setDomainLanguagePreference("git", "tr");
    });
    try {
      // Header menu updates without repository state changes and opens localized pickers.
      const toggle = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
      await act(async () => toggle.click());
      await act(async () => {});
      const topLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
        (button) => button.textContent?.trim(),
      );
      expect(topLabels).toContain("Dala geç…");

      const stashGroup = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find(
        (button) => button.textContent?.trim() === "Zula" || button.textContent?.trim() === "Stash",
      )!;
      await act(async () => stashGroup.click());
      await act(async () => {});
      const applyStash = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((button) => button.textContent?.trim() === "Zula uygula…")!;
      await act(async () => applyStash.click());
      await act(async () => {});
      expect(document.body.textContent).toContain("Zula uygula");
      // Close stash picker and open Merge Branch picker to verify translated "remote" detail.
      const closeBtn = document.querySelector<HTMLButtonElement>('[aria-label="Kapat"]');
      await act(async () => closeBtn?.click());
      await act(async () => toggle.click());
      await act(async () => {});
      const branchGroup = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((button) => button.textContent?.trim() === "Dal")!;
      await act(async () => branchGroup.click());
      await act(async () => {});
      const mergeBranch = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((button) => button.textContent?.trim() === "Dalı birleştir…")!;
      await act(async () => mergeBranch.click());
      await act(async () => {});
      expect(document.body.textContent).toContain("origin/feature");
      expect(document.body.textContent).toContain("uzak");
      const closeMerge = document.querySelector<HTMLButtonElement>('[aria-label="Kapat"]');
      await act(async () => closeMerge?.click());

      // Changed-file context menus translate both Stage Changes and Unstage Changes.
      const unstagedRow = container
        .querySelector('[data-git-file="/repo/unstaged.ts"]')!
        .closest('[role="row"]')!;
      await act(async () => {
        unstagedRow.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
      await act(async () => {});
      const unstagedMenu = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].map((button) => button.textContent?.trim());
      expect(unstagedMenu).toContain("Değişiklikleri commit’e hazırla");

      const stagedRow = container
        .querySelector('[data-git-file="/repo/staged.ts"]')!
        .closest('[role="row"]')!;
      await act(async () => {
        stagedRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      await act(async () => {});
      const stagedMenu = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
        (button) => button.textContent?.trim(),
      );
      expect(stagedMenu).toContain("Değişiklikleri commit hazırlığından çıkar");
    } finally {
      await act(async () => {
        await setDomainLanguagePreference("git", previous);
      });
    }
  });
});

describe("GitActionsMenu lookup failure tracking and retry", () => {
  it("reports a failing lookup while retaining successful siblings, gating destructive actions, and retrying read-only", async () => {
    const sha = "d".repeat(40);
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    vi.mocked(gitOperationState).mockReset().mockResolvedValue("rebase");
    vi.mocked(gitStashList)
      .mockReset()
      .mockResolvedValue([{ index: 0, sha, message: "WIP", timestamp: 1 }]);
    vi.mocked(gitRemotes)
      .mockReset()
      .mockResolvedValue([{ name: "origin", url: "https://example.com/a.git" }]);
    vi.mocked(gitTags).mockReset().mockResolvedValue([]);

    await renderPanel();
    vi.mocked(gitOperationState).mockClear();
    vi.mocked(gitStashList).mockClear();
    vi.mocked(gitRemotes).mockClear();
    vi.mocked(gitTags).mockReset().mockRejectedValueOnce(new Error("tag read failed"));

    await openBranchMenu();

    // Error feedback is shown with retry, and menu exposes read-only Retry item.
    expect(container.textContent).toContain("Couldn’t load Git options");
    const retryMenuItem = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Retry"));
    expect(retryMenuItem).toBeDefined();

    // Successful sibling (Stash) remains enabled.
    const stashGroup = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Stash",
    )!;
    await act(async () => stashGroup.click());
    await act(async () => {});
    const dropAll = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Drop All Stashes…",
    )!;
    expect(dropAll.disabled).toBe(false);

    // Failed lookup's destructive action (Delete Tag…) stays disabled.
    const tagsGroup = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Tags",
    )!;
    await act(async () => tagsGroup.click());
    await act(async () => {});
    const deleteTag = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Delete Tag…",
    )!;
    expect(deleteTag.disabled).toBe(true);

    // Retry only re-runs the failed lookup (tags), keeps menu open, clears error, enables Delete Tag….
    vi.mocked(gitOperationState).mockClear();
    vi.mocked(gitStashList).mockClear();
    vi.mocked(gitRemotes).mockClear();
    vi.mocked(gitTags).mockReset().mockResolvedValueOnce(["v1.0.0"]);
    await act(async () => retryMenuItem!.click());
    await act(async () => {});

    expect(gitTags).toHaveBeenCalledTimes(1);
    expect(gitStashList).not.toHaveBeenCalled();
    expect(gitRemotes).not.toHaveBeenCalled();
    expect(gitOperationState).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Couldn’t load Git options");
    const deleteTagAfter = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.trim() === "Delete Tag…")!;
    expect(deleteTagAfter.disabled).toBe(false);
  });

  it.each([
    ["operation", () => vi.mocked(gitOperationState).mockRejectedValueOnce(new Error("op failed"))],
    ["stashes", () => vi.mocked(gitStashList).mockRejectedValueOnce(new Error("stash failed"))],
    ["remotes", () => vi.mocked(gitRemotes).mockRejectedValueOnce(new Error("remote failed"))],
  ] as const)(
    "surfaces a rejected %s lookup without showing an error on empty results",
    async (_kind, fail) => {
      vi.mocked(gitDiffIndex).mockResolvedValue(index());
      vi.mocked(gitOperationState).mockReset().mockResolvedValue(null);
      vi.mocked(gitStashList).mockReset().mockResolvedValue([]);
      vi.mocked(gitRemotes).mockReset().mockResolvedValue([]);
      vi.mocked(gitTags).mockReset().mockResolvedValue([]);
      await renderPanel();

      // First open with genuinely empty results: no error feedback and no Retry item.
      await openBranchMenu();
      expect(container.textContent).not.toContain("Couldn’t load Git options");
      expect(
        [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].some((button) =>
          button.textContent?.includes("Retry"),
        ),
      ).toBe(false);
      // Close menu.
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[aria-label="Branch actions"]')!.click();
      });

      // Reopen with one lookup failing: surfaces feedback and Retry.
      fail();
      await openBranchMenu();
      expect(container.textContent).toContain("Couldn’t load Git options");
    },
  );

  it("ignores a late lookup response after closing the menu", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    vi.mocked(gitOperationState).mockReset().mockResolvedValue(null);
    vi.mocked(gitStashList).mockReset().mockResolvedValue([]);
    vi.mocked(gitRemotes).mockReset().mockResolvedValue([]);
    let rejectLateTags!: (error: Error) => void;
    vi.mocked(gitTags)
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<string[]>((_resolve, reject) => {
            rejectLateTags = reject;
          }),
      );

    await renderPanel();
    await openBranchMenu();
    // Close the menu before the slow lookup settles.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Branch actions"]')!.click();
    });
    await act(async () => {
      rejectLateTags(new Error("stale failure after close"));
    });
    expect(container.textContent).not.toContain("stale failure after close");
    expect(container.textContent).not.toContain("Couldn’t load Git options");
  });

  it("clears lookup feedback after a failed open, close, and fully successful reopen without clobbering unrelated feedback", async () => {
    vi.mocked(gitDiffIndex).mockResolvedValue(index());
    vi.mocked(gitOperationState).mockReset().mockResolvedValue(null);
    vi.mocked(gitStashList).mockReset().mockResolvedValue([]);
    vi.mocked(gitRemotes).mockReset().mockResolvedValue([]);
    vi.mocked(gitTags).mockReset().mockRejectedValueOnce(new Error("tag read failed"));

    await renderPanel();
    await openBranchMenu();
    expect(container.textContent).toContain("Couldn’t load Git options");

    // Close the menu.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Branch actions"]')!.click();
    });

    // Reopen with all lookups succeeding: old lookup error must be cleared.
    vi.mocked(gitTags).mockReset().mockResolvedValue(["v1.0.0"]);
    await openBranchMenu();
    expect(container.textContent).not.toContain("Couldn’t load Git options");

    // Close, publish an unrelated action error, and reopen cleanly: unrelated feedback stays.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Branch actions"]')!.click();
    });
    const { setGitFeedback } = await import("../model/gitPanelState");
    await act(async () => {
      setGitFeedback("/repo", { kind: "error", title: "Unrelated push failure" });
    });
    expect(container.textContent).toContain("Unrelated push failure");
    await openBranchMenu();
    expect(container.textContent).toContain("Unrelated push failure");
    await act(async () => {
      setGitFeedback("/repo", null);
    });
  });
});
