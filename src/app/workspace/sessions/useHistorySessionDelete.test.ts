// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { summaryFromSession } from "../../../features/sessions/data/sessionHistory";
import {
  dismissSessionDeletionStatus,
  getSessionDeletionStatus,
} from "../../../features/sessions/model/sessionDeletionStatus";
import { SessionDeletionNotice } from "../../../features/sessions/ui/SessionDeletionNotice";
import { setLanguagePreference } from "../../../shared/i18n";
import { newTab } from "../../../features/workspace/model/layout";
import { noteShownRun, resetShownRunsForTests } from "../control/shownRuns";
import { useHistorySessionDelete, type HistorySessionDeleteDeps } from "./useHistorySessionDelete";

const storage = vi.hoisted(() => ({
  archive: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  confirmInApp: vi.fn(),
  notice: vi.fn(),
  forget: vi.fn(async () => undefined),
  listWorktrees: vi.fn(async () => ({ worktrees: [] as unknown[] })),
}));
vi.mock("../../../shared/model/appConfirm", async (original) => ({
  ...(await original<typeof import("../../../shared/model/appConfirm")>()),
  confirmInApp: storage.confirmInApp,
}));
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: storage.notice } }));
vi.mock("../../../features/sessions/data/sessionStore", () => ({
  setSessionArchived: storage.archive,
  deleteSession: storage.remove,
  shouldPersistSession: () => true,
  upsertSession: vi.fn(),
}));
vi.mock("../../../features/sessions/model/confirmSessionDelete", () => ({
  confirmSessionDelete: storage.confirm,
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  forgetHarnessSession: storage.forget,
}));
vi.mock("../../../features/source-control/model/worktrees", async (original) => ({
  ...(await original<typeof import("../../../features/source-control/model/worktrees")>()),
  listWorktrees: storage.listWorktrees,
}));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: {
    forSession: () => undefined,
    deleteSession: (_id: string, remove: () => Promise<void>) => remove(),
  },
}));
vi.mock("./crewManagedGuard", () => ({
  refuseCrewManagedSession: () => false,
  reportCrewManagedRefusal: () => false,
}));

let root: Root;
let deps: HistorySessionDeleteDeps;
let actions: ReturnType<typeof useHistorySessionDelete>;
const current = { ...newSession("cursor", "/current"), id: "current" };
const listed = summaryFromSession({ ...newSession("cursor", "/owning"), id: "listed" });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  storage.archive.mockReset().mockResolvedValue(undefined);
  storage.remove.mockReset().mockResolvedValue(undefined);
  storage.confirm.mockReset().mockResolvedValue(true);
  storage.confirmInApp.mockReset();
  storage.notice.mockReset();
  storage.forget.mockReset().mockResolvedValue(undefined);
  storage.listWorktrees.mockReset().mockResolvedValue({ worktrees: [] });
  const tab = newTab(current.id);
  deps = {
    sessions: {
      sessionsRef: { current: [current] },
      setSessions: vi.fn(),
      history: [summaryFromSession(current)],
      setHistory: (update) => {
        deps.sessions.history =
          typeof update === "function" ? update(deps.sessions.history) : update;
      },
      setStoredLinkedSessions: vi.fn(),
      loadedSessionCache: { current: new Map() },
      sessionLoads: { current: new Map() },
      lastPersisted: { current: new Map() },
      pendingPersist: { current: new Map() },
      invalidateLoadedSession: vi.fn(),
      refreshHistory: vi.fn(async () => undefined),
      sidebarCwd: current.cwd,
    },
    tabs: {
      tabsRef: { current: [tab] },
      activeTabIdRef: { current: tab.id },
      dirtyFilesRef: { current: new Set() },
      setTabs: vi.fn(),
      setDirtyFiles: vi.fn(),
      setComposerFocused: vi.fn(),
      activateTab: vi.fn(),
      tabWorkspace: () => current.cwd,
      tabWorktreeOf: () => null,
      tabCloseScope: "project",
    },
    removal: {
      removingSessionIds: { current: new Set() },
      switchingWorktrees: { current: new Map() },
      deleteConfirmationPending: { current: false },
      setSessionDeleteDialog: vi.fn(),
      stopSessionForRemoval: vi.fn(async () => undefined),
      onRemoveWorktree: vi.fn(),
    },
  };
  function Harness() {
    actions = useHistorySessionDelete(deps);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});

afterEach(async () => {
  for (const status of getSessionDeletionStatus()) dismissSessionDeletionStatus(status.sessionId);
  await setLanguagePreference("en");
  await act(async () => root.unmount());
  resetShownRunsForTests();
  vi.unstubAllGlobals();
});

it("preflights every worktree chat before deleting the first", async () => {
  noteShownRun("last", { status: "running", runId: "run", updatedAt: 1 });
  expect(await actions.onDeleteWorktreeSessions(["first", "last"])).toBe(false);
  expect(storage.remove).not.toHaveBeenCalled();
  expect(deps.removal.stopSessionForRemoval).not.toHaveBeenCalled();
  expect(storage.confirmInApp).not.toHaveBeenCalled();
});

it("bulk delete skips chats already running and ones that start during confirmation", async () => {
  noteShownRun("busy", { status: "running", runId: "run", updatedAt: 1 });
  storage.confirm.mockImplementationOnce(async () => {
    noteShownRun("next", { status: "running", runId: "new", updatedAt: 2 });
    return true;
  });
  await actions.onDeleteHistorySessions(["busy", "next", "idle"]);
  expect(storage.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ count: 2, skippedRunning: 1 }),
  );
  expect(storage.confirmInApp).not.toHaveBeenCalled();
  expect(storage.remove).toHaveBeenCalledExactlyOnceWith("idle");
  expect(storage.notice).toHaveBeenCalledWith(
    expect.objectContaining({ message: "2 running conversations were skipped." }),
  );
});

it("passes the card's reviewed turn through the reporting delete without another dialog", async () => {
  noteShownRun(listed.id, { status: "running", runId: "later", updatedAt: 3 });
  const stop = vi.mocked(deps.removal.stopSessionForRemoval);
  stop.mockRejectedValueOnce(new Error("Run changed"));
  deps.sessions.pendingPersist.current.set(listed.id, current);
  await expect(actions.onDeleteHistorySessionNow(listed.id, false, "reviewed")).rejects.toThrow(
    "Run changed",
  );
  expect(stop).toHaveBeenCalledWith(listed.id, { stopRunId: "reviewed" });
  expect(storage.confirmInApp).not.toHaveBeenCalled();
  expect(storage.remove).not.toHaveBeenCalled();
  expect(deps.sessions.pendingPersist.current.has(listed.id)).toBe(true);
});

it("stops a running session only after the owner confirms, and never in bulk", async () => {
  const remove = (skip: boolean) =>
    actions.onRemoveHistorySession(listed.id, "archive", skip, undefined, listed);
  noteShownRun(listed.id, { status: "running", runId: "run-1", updatedAt: 1 });

  storage.confirmInApp.mockResolvedValue(false);
  expect(await remove(false)).toBe(false);
  expect(deps.removal.stopSessionForRemoval).not.toHaveBeenCalled();
  expect(storage.archive).not.toHaveBeenCalled();

  storage.confirmInApp.mockResolvedValue(true);
  expect(await remove(false)).toBe(true);
  expect(deps.removal.stopSessionForRemoval).toHaveBeenLastCalledWith(listed.id, {
    stopRunId: "run-1",
  });

  storage.confirmInApp.mockClear();
  await remove(true);
  expect(storage.confirmInApp).not.toHaveBeenCalled();
  expect(deps.removal.stopSessionForRemoval).toHaveBeenLastCalledWith(listed.id, {});
});

it.each(["archive", "delete"] as const)(
  "%s targets a listed session's owning project while keeping the current session open",
  async (mode) => {
    const originalTab = deps.tabs.tabsRef.current[0];
    expect(await actions.onRemoveHistorySession(listed.id, mode, false, undefined, listed)).toBe(
      true,
    );
    if (mode === "archive") {
      expect(storage.archive).toHaveBeenCalledWith(listed.id, true);
      expect(deps.sessions.history.find((entry) => entry.id === listed.id)).toMatchObject({
        cwd: listed.cwd,
        archived: true,
      });
    } else {
      expect(storage.remove).toHaveBeenCalledWith(listed.id);
    }
    expect(deps.sessions.sessionsRef.current).toEqual([current]);
    expect(deps.tabs.tabsRef.current).toEqual([originalTab]);
    expect(deps.tabs.activateTab).not.toHaveBeenCalled();
  },
);

it.each(["archive", "delete"] as const)(
  "%s retains checkout-switch protection for listed sessions",
  async (mode) => {
    deps.removal.switchingWorktrees.current.set(listed.id, "/other-checkout");
    const errors = vi.fn();
    expect(await actions.onRemoveHistorySession(listed.id, mode, false, errors, listed)).toBe(
      false,
    );
    expect(errors).toHaveBeenCalledWith("This conversation's checkout is being switched.");
    expect(storage.archive).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
    expect(deps.removal.stopSessionForRemoval).not.toHaveBeenCalled();
  },
);

it("shows localized provider-cleanup and skipped-worktree warnings with technical details in a second locale", async () => {
  await setLanguagePreference("de");
  const noticeContainer = document.createElement("div");
  document.body.append(noticeContainer);
  const noticeRoot = createRoot(noticeContainer);
  try {
    // 1. Without requested worktree removal: rejected provider release reports provider cleanup, not a kept worktree.
    storage.forget.mockRejectedValueOnce(new Error("EPERM: provider pid 42"));
    expect(await actions.onRemoveHistorySession(current.id, "delete", true)).toBe(true);
    expect(storage.remove).toHaveBeenCalledWith(current.id);
    expect(getSessionDeletionStatus()).toEqual([
      expect.objectContaining({
        sessionId: current.id,
        outcome: "deleted",
        warning: "provider-cleanup",
        error: "EPERM: provider pid 42",
      }),
    ]);

    await act(async () =>
      noticeRoot.render(createElement(SessionDeletionNotice, { cwd: current.cwd })),
    );
    expect(noticeContainer.textContent).toContain(
      "Unterhaltung gelöscht. Ein Agent-Prozess läuft möglicherweise noch.",
    );
    expect(noticeContainer.textContent).not.toContain("Worktree");
    const detailsTrigger = noticeContainer.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );
    await act(async () => detailsTrigger?.click());
    expect(noticeContainer.textContent).toContain("EPERM: provider pid 42");
    dismissSessionDeletionStatus(current.id);

    // 2. With requested worktree removal: rejected provider release skips worktree removal and localizes the warning.
    const worktreeSession = {
      ...newSession("cursor", "/current"),
      id: "wt-session",
      worktreeCwd: "/current-wt",
      branch: "feat/test",
    };
    deps.sessions.sessionsRef.current = [worktreeSession];
    deps.sessions.history = [summaryFromSession(worktreeSession)];
    storage.listWorktrees.mockResolvedValueOnce({
      worktrees: [{ path: "/current-wt", isMain: false, locked: false, branch: "feat/test" }],
    });
    vi.mocked(deps.removal.setSessionDeleteDialog).mockImplementationOnce((dialog) => {
      if (dialog && typeof dialog !== "function") {
        dialog.resolve({ confirmed: true, deleteWorktree: true });
      }
    });
    storage.forget.mockRejectedValueOnce(new Error("ESRCH: child still alive"));
    expect(await actions.onRemoveHistorySession(worktreeSession.id, "delete", false)).toBe(true);
    expect(deps.removal.onRemoveWorktree).not.toHaveBeenCalled();
    expect(getSessionDeletionStatus()).toEqual([
      expect.objectContaining({
        sessionId: worktreeSession.id,
        outcome: "deleted",
        warning: "worktree-skipped",
        error: "ESRCH: child still alive",
      }),
    ]);

    await act(async () =>
      noticeRoot.render(createElement(SessionDeletionNotice, { cwd: current.cwd })),
    );
    expect(noticeContainer.textContent).toContain(
      "Unterhaltung gelöscht. Ihr Worktree wurde beibehalten, weil das Beenden des Agenten nicht bestätigt werden konnte.",
    );
    const detailsTrigger2 = noticeContainer.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );
    await act(async () => detailsTrigger2?.click());
    expect(noticeContainer.textContent).toContain("ESRCH: child still alive");
  } finally {
    await act(async () => noticeRoot.unmount());
    noticeContainer.remove();
  }
});
