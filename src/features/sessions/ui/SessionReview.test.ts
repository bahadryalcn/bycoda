// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionReview, useSessionReviewEligibility } from "./SessionReview";
import { RECORDING_POLL } from "../model/checkpointRecording";
import { setMarkdownViewMode, useMarkdownMode } from "./MarkdownModeToggle";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { toast } from "../../../shared/ui/ToastRegion";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  reviewSupport: vi.fn(),
  keep: vi.fn(),
  undo: vi.fn(),
  reveal: vi.fn(async () => {}),
  openDefault: vi.fn(async () => {}),
  copy: vi.fn(async () => {}),
  message: vi.fn(async () => {}),
  confirm: vi.fn(async (_request: { title: string; confirmLabel: string }) => true),
  trust: vi.fn(async (_cwd: string) => {}),
  subscribeGitChanged: vi.fn((_listener: () => void, _filter?: { cwd?: string }) => () => {}),
}));
vi.mock("../model/checkpoint", () => ({
  sessionCheckpointStatus: mocks.status,
  subscribeReviewChanged: () => () => {},
  keepSessionChanges: mocks.keep,
  undoSessionChanges: mocks.undo,
}));
vi.mock("../../connections/public/remoteCapabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/remoteCapabilities")>()),
  useRemoteSupports: mocks.reviewSupport,
}));
vi.mock("../../../platform/tauri/fs", () => ({
  basename: (path: string) => path.split("/").pop(),
  subscribeGitChanged: mocks.subscribeGitChanged,
  notifyGitChanged: vi.fn(),
  gitTrustRepository: mocks.trust,
  revealPath: mocks.reveal,
  openPathWithDefaultApp: mocks.openDefault,
}));
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: mocks.copy }));
vi.mock("../../../shared/model/appConfirm", () => ({ confirmInApp: mocks.confirm }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: mocks.message }));
vi.mock("../../files/model/fileIndex", () => ({
  invalidateProjectFiles: vi.fn(),
}));
vi.mock("../../files/model/fileWatch", () => ({
  invalidateWatchedFiles: vi.fn(),
}));

let root: Root;
let container: HTMLDivElement;
const onOpenDiff = vi.fn();
const onOpenFile = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.reviewSupport.mockReturnValue(true);
  mocks.status.mockResolvedValue({
    files: [
      {
        path: "/repo/src/main.ts",
        relative: "src/main.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        exact: false,
        undoable: false,
      },
    ],
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await render();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function render() {
  await act(async () =>
    root.render(
      createElement(SessionReview, {
        sessionId: "s1",
        cwd: "/repo",
        onOpenDiff,
        onOpenFile,
      }),
    ),
  );
}
it("keeps the review visible and explains a failed Keep operation", async () => {
  mocks.keep.mockRejectedValueOnce(new Error("Checkpoint unavailable"));
  const keep = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Keep",
  )!;
  await act(async () => keep.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not keep session changes.",
  );
  expect(row()).not.toBeNull();
  expect(keep.disabled).toBe(false);
});

it("shows a retryable status failure even when no file list has arrived", async () => {
  vi.useFakeTimers();
  try {
    const busy = new Error("Checkout is busy in /private/project");
    mocks.status.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    await renderRecording("other");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(RECORDING_POLL.baseMs));
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(container.textContent).toContain("Could not load the changes.");
    expect(container.textContent).not.toContain("/private/project");
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    )!;
    await act(async () => retry.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("shows a saved checkpoint failure without offering an ineffective refresh", async () => {
  mocks.status.mockRejectedValueOnce(
    new Error("Workspace checkpoint failed: Not a directory (os error 20)"),
  );
  await act(async () =>
    root.render(createElement(SessionReview, { sessionId: "failed", cwd: "/repo", onOpenDiff })),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not record this turn's changes.",
  );
  expect(container.querySelector("button")).toBeNull();
});

it("keeps a missing checkout quiet and never displays its path", async () => {
  mocks.status.mockRejectedValueOnce(new Error("/private/project: Not a directory"));
  await renderRecording("missing");
  expect(container.textContent).toBe("");
});

it("shows a permission failure without offering retry", async () => {
  mocks.status.mockRejectedValueOnce(new Error("EACCES: /private/project"));
  await renderRecording("permission");
  expect(container.textContent).toBe("Could not load the changes.");
  expect(container.querySelector("button")).toBeNull();
});

it("retains the saved change list after a failed refresh and requires recovery before mutation", async () => {
  mocks.status.mockRejectedValueOnce(new Error("Workspace lock is busy"));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 240));
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load the changes.",
  );
  expect(row()).not.toBeNull();
  const keep = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Keep",
  )!;
  expect(keep.getAttribute("aria-disabled")).toBe("true");
  const retry = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(row()).not.toBeNull();
  expect(keep.disabled).toBe(false);
});

it("offers status-only Refresh for retained rows on non-transient failure with accessible Undo reason, and avoids external-change hint while Keep runs", async () => {
  mocks.status.mockResolvedValue({
    files: [
      {
        path: "/repo/src/main.ts",
        relative: "src/main.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        exact: true,
        undoable: true,
      },
    ],
  });
  await act(async () =>
    root.render(
      createElement(SessionReview, {
        sessionId: "undoable-refresh",
        cwd: "/repo",
        onOpenDiff,
        onOpenFile,
      }),
    ),
  );
  mocks.status.mockRejectedValueOnce(new Error("EACCES: /private/project"));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 240));
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load the changes.",
  );
  expect(row()).not.toBeNull();

  const undo = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Undo",
  )!;
  expect(undo.disabled).toBe(false);
  expect(undo.getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    undo.focus();
  });
  const staleTip = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  expect(staleTip).toContain("Could not load the changes.");
  expect(staleTip).not.toContain("changed outside this session");
  await act(async () => {
    undo.blur();
  });

  // Status-only Refresh recovers retained rows without running Keep or Undo mutations.
  const refresh = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Refresh",
  )!;
  expect(refresh).toBeDefined();
  await act(async () => refresh.click());
  expect(mocks.keep).not.toHaveBeenCalled();
  expect(mocks.undo).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(undo.getAttribute("aria-disabled")).toBeNull();

  // While Keep is pending, Undo explains the active action (not external file changes) and blocks duplicate mutations.
  let resolveKeep!: (value: { files: [] }) => void;
  mocks.keep.mockReturnValueOnce(
    new Promise((done) => {
      resolveKeep = done;
    }),
  );
  const keep = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Keep",
  )!;
  await act(async () => {
    keep.click();
  });
  expect(undo.getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    undo.focus();
  });
  const actingTip = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  expect(actingTip).toContain("Wait for the current action to finish.");
  expect(actingTip).not.toContain("changed outside this session");
  await act(async () => {
    undo.click();
    keep.click();
  });
  expect(mocks.keep).toHaveBeenCalledTimes(1);
  expect(mocks.undo).not.toHaveBeenCalled();
  await act(async () => resolveKeep({ files: [] }));
});

it("keeps focus and progress on Keep until its operation settles", async () => {
  let resolve!: (value: { files: [] }) => void;
  mocks.keep.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const keep = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Keep",
  )!;
  keep.focus();
  act(() => {
    keep.click();
    keep.click();
  });
  expect(mocks.keep).toHaveBeenCalledTimes(1);
  expect(keep.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(keep);
  expect(row()).not.toBeNull();
  await act(async () => resolve({ files: [] }));
  // Nothing is left to review: the file rows go and a one-line receipt names the choice.
  expect(row()).toBeNull();
  expect(
    container
      .querySelector("[data-session-review-receipt]")
      ?.getAttribute("data-session-review-receipt"),
  ).toBe("kept");
});

it("automatically refreshes a recording checkpoint without presenting it as an error", async () => {
  vi.useFakeTimers();
  try {
    mocks.status.mockRejectedValueOnce("Workspace checkpoint is still recording this turn");
    await act(async () =>
      root.render(
        createElement(SessionReview, { sessionId: "recording", cwd: "/repo", onOpenDiff }),
      ),
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container.querySelector('[role="status"][aria-label="Loading changes…"]'),
    ).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(container.querySelector("[data-session-review]")).not.toBeNull();
    expect(container.querySelector('[role="status"]:not([class*="srOnly"])')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("cancels recording polling when another session is displayed", async () => {
  vi.useFakeTimers();
  try {
    mocks.status.mockRejectedValueOnce(
      new Error("Workspace checkpoint is still recording this turn"),
    );
    await act(async () =>
      root.render(
        createElement(SessionReview, { sessionId: "recording", cwd: "/repo", onOpenDiff }),
      ),
    );
    await act(async () =>
      root.render(
        createElement(SessionReview, { sessionId: "replacement", cwd: "/repo", onOpenDiff }),
      ),
    );
    const calls = mocks.status.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(mocks.status).toHaveBeenCalledTimes(calls);
    expect(container.querySelector('[role="status"]:not([class*="srOnly"])')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

async function renderRecording(sessionId: string) {
  await act(async () =>
    root.render(createElement(SessionReview, { sessionId, cwd: "/repo", onOpenDiff })),
  );
}
function stalledAlert() {
  return [...container.querySelectorAll('[role="status"]')].find((node) =>
    node.textContent?.includes("Still recording"),
  );
}
function refreshButton() {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Refresh",
  )!;
}

function ReviewAccessoryFixture({ projectCwd, workCwd }: { projectCwd: string; workCwd: string }) {
  return useSessionReviewEligibility(projectCwd, workCwd)
    ? createElement(SessionReview, { sessionId: "settled", cwd: workCwd, onOpenDiff })
    : null;
}

it.each([false, true])("skips scratch review whether the directory exists (%s)", async (exists) => {
  mocks.status.mockClear();
  if (exists) mocks.status.mockResolvedValueOnce({ files: [] });
  else mocks.status.mockRejectedValueOnce(new Error("/private/scratch: Not a directory"));
  try {
    await act(async () =>
      root.render(
        createElement(ReviewAccessoryFixture, {
          projectCwd: "~",
          workCwd: "~/.bycoda-host/scratch/session-settled",
        }),
      ),
    );
    expect(mocks.status).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  } finally {
    mocks.status.mockReset();
  }
});

it.each([undefined, false, true])(
  "loads a project checkout only with review support (%s)",
  async (supported) => {
    mocks.status.mockClear();
    mocks.reviewSupport.mockReturnValue(supported);
    const workCwd = "remote://machine/project-worktree";
    await act(async () =>
      root.render(createElement(ReviewAccessoryFixture, { projectCwd: "/project", workCwd })),
    );
    expect(mocks.reviewSupport).toHaveBeenCalledWith(workCwd, "sessions.checkpoint-review");
    if (supported) expect(mocks.status).toHaveBeenCalledWith("settled", workCwd);
    else expect(mocks.status).not.toHaveBeenCalled();
  },
);

it("treats the typed recording code as a wait, not an error", async () => {
  vi.useFakeTimers();
  try {
    mocks.status.mockRejectedValueOnce(new Error("Checkpoint reworded [CHECKPOINT_RECORDING]"));
    await renderRecording("typed");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container.querySelector('[role="status"][aria-label="Loading changes…"]'),
    ).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(container.querySelector("[data-session-review]")).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("backs off, stops after a bounded number of polls and offers an explicit refresh", async () => {
  vi.useFakeTimers();
  try {
    mocks.status.mockRejectedValue(new Error("Workspace checkpoint is still recording this turn"));
    await renderRecording("stuck");
    const calls = mocks.status.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(mocks.status).toHaveBeenCalledTimes(calls);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(mocks.status).toHaveBeenCalledTimes(calls + 1);
    // The second wait is 2 s, not another second.
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(mocks.status).toHaveBeenCalledTimes(calls + 1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(mocks.status).toHaveBeenCalledTimes(calls + 2);

    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(mocks.status).toHaveBeenCalledTimes(calls + RECORDING_POLL.maxAttempts);
    expect(stalledAlert()).toBeDefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"][aria-label="Loading changes…"]')).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(mocks.status).toHaveBeenCalledTimes(calls + RECORDING_POLL.maxAttempts);

    // An explicit refresh starts a new bounded wait.
    await act(async () => refreshButton().click());
    expect(mocks.status).toHaveBeenCalledTimes(calls + RECORDING_POLL.maxAttempts + 1);
    expect(
      container.querySelector('[role="status"][aria-label="Loading changes…"]'),
    ).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(mocks.status).toHaveBeenCalledTimes(calls + RECORDING_POLL.maxAttempts + 2);
  } finally {
    mocks.status.mockReset();
    vi.useRealTimers();
  }
});

it("recovers from a stalled wait when the checkpoint settles", async () => {
  vi.useFakeTimers();
  try {
    mocks.status.mockRejectedValue("Workspace checkpoint is still recording this turn");
    await renderRecording("recovering");
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(stalledAlert()).toBeDefined();
    mocks.status.mockReset();
    mocks.status.mockResolvedValue({
      files: [
        {
          path: "/repo/src/done.ts",
          relative: "src/done.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          exact: true,
          undoable: true,
        },
      ],
    });
    await act(async () => refreshButton().click());
    expect(stalledAlert()).toBeUndefined();
    expect(container.querySelector("[data-session-review]")).not.toBeNull();
  } finally {
    mocks.status.mockReset();
    vi.useRealTimers();
  }
});

it("surfaces a different failure while waiting instead of polling on", async () => {
  vi.useFakeTimers();
  try {
    mocks.status.mockRejectedValueOnce(
      new Error("Workspace checkpoint is still recording this turn"),
    );
    mocks.status.mockRejectedValueOnce(new Error("Status unavailable"));
    await renderRecording("changes-mind");
    const calls = mocks.status.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not load the changes.",
    );
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(mocks.status).toHaveBeenCalledTimes(calls + 1);
  } finally {
    vi.useRealTimers();
  }
});

it("does not poll while the page is hidden and resumes when it is visible", async () => {
  vi.useFakeTimers();
  let hidden = true;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  try {
    mocks.status.mockRejectedValueOnce(
      new Error("Workspace checkpoint is still recording this turn"),
    );
    await renderRecording("hidden");
    const calls = mocks.status.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(mocks.status).toHaveBeenCalledTimes(calls);
    expect(
      container.querySelector('[role="status"][aria-label="Loading changes…"]'),
    ).not.toBeNull();
    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mocks.status).toHaveBeenCalledTimes(calls + 1);
    expect(container.querySelector("[data-session-review]")).not.toBeNull();
  } finally {
    delete (document as { hidden?: boolean }).hidden;
    vi.useRealTimers();
  }
});

it("explains a failed checkpoint from its typed code without showing the code", async () => {
  mocks.status.mockRejectedValueOnce(new Error("Disk full [CHECKPOINT_FAILED]"));
  await renderRecording("typed-failed");
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Could not record this turn's changes.");
  expect(alert?.textContent).not.toContain("Disk full");
  expect(alert?.textContent).not.toContain("CHECKPOINT_FAILED");
  expect(refreshButton()).toBeUndefined();
});

const untrusted = () => Object.assign(new Error("x"), { code: "CHECKPOINT_UNTRUSTED" });
const trustButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Trust this repository",
  );

it("explains an untrusted folder and reloads after the owner confirms trust", async () => {
  mocks.status.mockRejectedValueOnce(untrusted());
  await renderRecording("untrusted");
  expect(container.textContent).toContain("Git doesn't trust this folder");
  expect(container.textContent).not.toContain("Could not record");

  mocks.confirm.mockResolvedValueOnce(false);
  await act(async () => trustButton()!.click());
  expect(mocks.trust).not.toHaveBeenCalled();

  const reads = mocks.status.mock.calls.length;
  await act(async () => trustButton()!.click());
  expect(mocks.confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: expect.stringContaining("/repo"),
      confirmLabel: "Trust this repository",
    }),
  );
  expect(mocks.trust).toHaveBeenCalledExactlyOnceWith("/repo");
  expect(mocks.status.mock.calls.length).toBe(reads + 1);
  expect(trustButton()).toBeUndefined();
});

it("keeps the trust action when trusting fails and says so", async () => {
  mocks.status.mockRejectedValueOnce(untrusted());
  await renderRecording("untrusted-failure");
  mocks.trust.mockRejectedValueOnce(new Error("Trust must target the repository root"));
  await act(async () => trustButton()!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not trust repository",
  );
  expect(trustButton()).toBeDefined();
});

it("discards a status response from a previously displayed session", async () => {
  let finish!: (value: { files: unknown[] }) => void;
  mocks.status.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () =>
    root.render(createElement(SessionReview, { sessionId: "slow", cwd: "/repo", onOpenDiff })),
  );
  mocks.status.mockResolvedValueOnce({ files: [] });
  await act(async () =>
    root.render(createElement(SessionReview, { sessionId: "new", cwd: "/repo", onOpenDiff })),
  );
  await act(async () =>
    finish({
      files: [
        {
          path: "/repo/old.ts",
          relative: "old.ts",
          additions: 1,
          deletions: 0,
          undoable: true,
          exact: true,
        },
      ],
    }),
  );
  expect(container.querySelector("[data-session-review]")).toBeNull();
});

function row() {
  return container.querySelector<HTMLButtonElement>("[data-session-review] ul li button")!;
}
function openMenu() {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: 80,
  });
  act(() => row().dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(onOpenDiff).not.toHaveBeenCalled();
  return document.querySelector<HTMLElement>('[role="menu"][aria-label="Changed file actions"]')!;
}
function item(menu: HTMLElement, label: string) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (button) => button.textContent === label,
  )!;
}
const revealLabel = IS_MAC
  ? "Reveal in Finder"
  : IS_WIN
    ? "Reveal in File Explorer"
    : "Open containing folder";

it("replaces the browser menu and reveals mixed, non-undoable changes", async () => {
  const menu = openMenu();
  expect(item(menu, revealLabel).disabled).toBe(false);
  await act(async () => item(menu, revealLabel).click());
  expect(mocks.reveal).toHaveBeenCalledWith("/repo/src/main.ts");
  expect(document.querySelector('[aria-label="Changed file actions"]')).toBeNull();
});
it("opens the selected checkpoint diff with session context", async () => {
  const menu = openMenu();
  await act(async () => item(menu, "View Changes").click());
  expect(onOpenDiff).toHaveBeenCalledWith("/repo/src/main.ts", {
    sessionId: "s1",
    cwd: "/repo",
  });
});
it("opens the actual file in the app", async () => {
  const menu = openMenu();
  const open = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (button) => button.textContent?.startsWith("Open in "),
  )!;
  await act(async () => open.click());
  expect(onOpenFile).toHaveBeenCalledWith("/repo/src/main.ts");
});
it.each([
  ["Copy path", "/repo/src/main.ts"],
  ["Copy relative path", "src/main.ts"],
])("%s copies the correct path", async (label, path) => {
  const menu = openMenu();
  await act(async () => item(menu, label).click());
  expect(mocks.copy).toHaveBeenCalledWith(path);
});
it("supports Shift+F10 and Escape with focus returning to the row", () => {
  row().focus();
  act(() =>
    row().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F10",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  const menu = document.querySelector<HTMLElement>('[aria-label="Changed file actions"]')!;
  expect(menu).not.toBeNull();
  act(() =>
    menu.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.querySelector('[aria-label="Changed file actions"]')).toBeNull();
  expect(document.activeElement).toBe(row());
});
it("keeps reveal available for deleted files and targets the parent", async () => {
  await act(async () => {
    root.unmount();
    mocks.status.mockResolvedValue({
      files: [
        {
          path: "/repo/src/main.ts",
          relative: "src/main.ts",
          status: "deleted",
          additions: 0,
          deletions: 1,
          exact: true,
          undoable: true,
        },
      ],
    });
    root = createRoot(container);
  });
  await render();
  const menu = openMenu();
  expect(item(menu, "Open in default app").disabled).toBe(true);
  expect(item(menu, revealLabel).disabled).toBe(false);
  await act(async () => item(menu, revealLabel).click());
  expect(mocks.reveal).toHaveBeenCalledWith("/repo/src");
});
it("reports native reveal errors", async () => {
  const show = vi.spyOn(toast, "show").mockImplementation(() => "");
  try {
    mocks.reveal.mockRejectedValueOnce(new Error("Folder unavailable"));
    const menu = openMenu();
    await act(async () => item(menu, revealLabel).click());
    expect(mocks.message).not.toHaveBeenCalled();
    // One owner: the failure surfaces as a danger toast, not a second inline error.
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "danger", message: "Folder unavailable" }),
    );
  } finally {
    show.mockRestore();
  }
});

it.each(["md", "html", "png", "svg", "pdf"])(
  "previews a %s file instead of opening its diff",
  async (extension) => {
    const path = `/repo/preview.${extension}`;
    act(() => root.unmount());
    mocks.status.mockResolvedValue({
      files: [
        {
          path,
          relative: `preview.${extension}`,
          status: "modified",
          additions: 1,
          deletions: 0,
          exact: true,
          undoable: true,
        },
      ],
    });
    setMarkdownViewMode(path, "source");
    root = createRoot(container);
    await render();
    const probeContainer = document.createElement("div");
    const probeRoot = createRoot(probeContainer);
    let mode: string | undefined;
    function Probe() {
      [mode] = useMarkdownMode(path);
      return null;
    }
    try {
      act(() => probeRoot.render(createElement(Probe)));
      expect(mode).toBe("source");
      const menu = openMenu();
      await act(async () => item(menu, "Preview").click());
      expect(onOpenFile).toHaveBeenCalledWith(path);
      expect(onOpenDiff).not.toHaveBeenCalled();
      expect(mode).toBe("preview");
    } finally {
      act(() => probeRoot.unmount());
    }
  },
);

it("explains that an orchestration run locks Undo", async () => {
  mocks.status.mockResolvedValueOnce({
    files: [
      {
        path: "/repo/src/main.ts",
        relative: "src/main.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        exact: true,
        undoable: true,
      },
    ],
  });
  await act(async () =>
    root.render(
      createElement(SessionReview, {
        sessionId: "orchestrated",
        cwd: "/repo",
        undoLockReason: "orchestration",
        onOpenDiff,
      }),
    ),
  );
  const undo = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Undo",
  );
  expect(undo).not.toBeNull();
  expect(undo?.disabled).toBe(false);
  expect(undo?.getAttribute("aria-disabled")).toBe("true");
  expect(undo!.hasAttribute("data-tooltip-owner")).toBe(true);
  expect(undo!.hasAttribute("title")).toBe(false);
  await act(async () => {
    undo!.focus();
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    "Undo is unavailable while an orchestration run is active or paused",
  );
  await act(async () => {
    undo!.blur();
  });
  await act(async () => {
    undo!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    "Undo is unavailable while an orchestration run is active or paused",
  );
});

it("omits Preview for source files without a rendered viewer", () => {
  expect(item(openMenu(), "Preview")).toBeUndefined();
});

it("scopes git-change refreshes to the session checkout", () => {
  expect(mocks.subscribeGitChanged).toHaveBeenCalledWith(expect.any(Function), { cwd: "/repo" });
});
