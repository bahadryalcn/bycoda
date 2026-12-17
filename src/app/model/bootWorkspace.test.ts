import { beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../features/sessions/model/session";
import { newTab } from "../../features/workspace/model/layout";
import { collectWorkspaceSnapshot } from "../../features/workspace/model/workspaceSnapshot";
vi.mock("./sessionWindowOwnership", () => ({
  claimRestoredSessions: vi.fn().mockResolvedValue(new Set()),
  abortRestoredSession: vi.fn().mockResolvedValue(undefined),
  remoteSessionOwnershipKey: (cwd: string, id: string) => `remote:${cwd}:${id}`,
}));

const store = vi.hoisted(() => ({
  loadWorkspaceSnapshot: vi.fn(),
  listInFlightSessions: vi.fn(),
  listDeletedSessionIds: vi.fn(),
  isSessionDeleted: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock("../../features/sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../features/sessions/data/sessionStore")>()),
  ...store,
}));
vi.mock("../../integrations/harness/core/registry", () => ({}));
vi.mock("../../integrations/harness/core/child", () => ({}));
vi.mock("./bootRestoreNotice", () => ({ showBootRestoreNotice: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  store.listInFlightSessions.mockResolvedValue([]);
  store.listDeletedSessionIds.mockResolvedValue([]);
  store.isSessionDeleted.mockReturnValue(false);
});

function savedWorkspace(count = 10) {
  const sessions = Array.from({ length: count }, (_, index) => ({
    ...newSession("codex", "/repo"),
    id: `session-${index}`,
    blocks: [{ id: `user-${index}`, role: "user" as const, text: "Hello" }],
  }));
  const tabs = sessions.map((session) => newTab(session.id));
  store.loadWorkspaceSnapshot.mockResolvedValue(
    collectWorkspaceSnapshot(tabs, sessions, tabs[0].id, "/repo", new Map()),
  );
  store.getSession.mockImplementation(
    async (id: string) => sessions.find((session) => session.id === id) ?? null,
  );
  return sessions;
}

it("restores ten idle tabs without rewriting their transcripts before first paint", async () => {
  const sessions = savedWorkspace();
  const { loadResumedWorkspace } = await import("./appLifecycle");
  const restored = await loadResumedWorkspace();
  expect(restored?.sessions.map((session) => session.id)).toEqual(
    sessions.map((session) => session.id),
  );
  expect(restored?.tabs).toHaveLength(10);
});

it("drops deleted active and inactive chats before rebuilding saved layout or recovery", async () => {
  const sessions = savedWorkspace();
  const deleted = [sessions[0].id, sessions[7].id];
  store.listDeletedSessionIds.mockResolvedValue(deleted);
  store.listInFlightSessions.mockResolvedValue(
    deleted.map((sessionId) => ({ sessionId, cwd: "/repo" })),
  );
  const { loadResumedWorkspace } = await import("./appLifecycle");
  const restored = await loadResumedWorkspace();
  expect(restored?.sessions.map((session) => session.id)).toEqual(
    sessions.filter((session) => !deleted.includes(session.id)).map((session) => session.id),
  );
  expect(restored?.tabs).toHaveLength(8);
  expect(store.getSession).not.toHaveBeenCalled();
  const { getSessionRecovery } = await import("../../features/workspace/model/sessionRecovery");
  expect(getSessionRecovery()).toBeNull();
});

it("keeps saved layout protected when deletion status cannot be verified", async () => {
  const sessions = savedWorkspace();
  store.listDeletedSessionIds.mockRejectedValue(new Error("database unavailable"));
  const { loadResumedWorkspace, workspaceSnapshotWriteBlocked } = await import("./appLifecycle");
  const { showBootRestoreNotice } = await import("./bootRestoreNotice");
  expect(await loadResumedWorkspace()).toBeNull();
  expect(workspaceSnapshotWriteBlocked()).toBe(true);
  expect(store.getSession).not.toHaveBeenCalled();

  const retry = vi.mocked(showBootRestoreNotice).mock.calls[0][0].canRead;
  expect(await retry()).toBe(false);
  expect(workspaceSnapshotWriteBlocked()).toBe(true);
  expect(store.listDeletedSessionIds).toHaveBeenLastCalledWith(
    sessions.map((session) => session.id),
  );

  store.listDeletedSessionIds.mockResolvedValue([]);
  expect(await retry()).toBe(true);
  expect(workspaceSnapshotWriteBlocked()).toBe(true);
  expect(vi.mocked(showBootRestoreNotice).mock.calls[0][0].subscribeRecovery).toBeTypeOf(
    "function",
  );
});

it("retries deletion verification when the local Host is still starting at boot", async () => {
  vi.useFakeTimers();
  try {
    const sessions = savedWorkspace();
    store.listDeletedSessionIds
      .mockRejectedValueOnce(new Error("This computer's Host is unavailable."))
      .mockRejectedValueOnce(new Error("This computer's Host is unavailable."))
      .mockResolvedValueOnce([]);
    const { loadResumedWorkspace, workspaceSnapshotWriteBlocked } = await import("./appLifecycle");
    const { showBootRestoreNotice } = await import("./bootRestoreNotice");
    const pending = loadResumedWorkspace();
    await vi.advanceTimersByTimeAsync(1_500);
    const restored = await pending;
    expect(restored?.tabs).toHaveLength(sessions.length);
    expect(workspaceSnapshotWriteBlocked()).toBe(false);
    expect(showBootRestoreNotice).not.toHaveBeenCalled();
    expect(store.listDeletedSessionIds).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("does not rebuild a deleted shell when deletion is confirmed during active hydration", async () => {
  const sessions = savedWorkspace();
  store.getSession.mockResolvedValue(null);
  store.isSessionDeleted.mockImplementation((id: string) => id === sessions[0].id);
  store.listInFlightSessions.mockResolvedValue([{ sessionId: sessions[0].id, cwd: "/repo" }]);
  const { loadResumedWorkspace } = await import("./appLifecycle");
  const restored = await loadResumedWorkspace();
  expect(restored?.sessions.map((session) => session.id)).not.toContain(sessions[0].id);
  expect(restored?.tabs).toHaveLength(9);
});

it("opens the active tail before reading inactive tabs, then hydrates them after mount", async () => {
  const sessions = savedWorkspace();
  let release!: (session: (typeof sessions)[number]) => void;
  const held = new Promise<(typeof sessions)[number]>((resolve) => {
    release = resolve;
  });
  store.getSession.mockImplementation((id: string) =>
    id === sessions[1].id
      ? held
      : Promise.resolve(sessions.find((session) => session.id === id) ?? null),
  );
  const lifecycle = await import("./appLifecycle");
  const restored = (await lifecycle.loadResumedWorkspace())!;
  expect(store.getSession.mock.calls.map(([id]) => id)).toEqual([sessions[0].id]);
  expect(restored.sessions[1].historyLoading).toBe(true);
  const state = await import("../../features/sessions/model/sessionsStore");
  state.resetSessionsStore(restored.sessions);
  const detach = lifecycle.setQuitWorkspace(
    state.getSessions,
    () => restored.tabs,
    () => restored.activeTabId,
    () => restored.projectCwd,
    () => [],
    () => new Map(),
    vi.fn(),
  );
  try {
    expect(store.getSession.mock.calls.map(([id]) => id)).toContain(sessions[1].id);
    release(sessions[1]);
    await vi.waitFor(() =>
      expect(state.getSessions().find((session) => session.id === sessions[1].id)?.blocks).toBe(
        sessions[1].blocks,
      ),
    );
    expect(
      state.getSessions().find((session) => session.id === sessions[1].id)?.historyLoading,
    ).not.toBe(true);
  } finally {
    release(sessions[1]);
    detach();
  }
});

it("does not overwrite a session edited while deferred boot IO is pending", async () => {
  const sessions = savedWorkspace();
  let release!: (session: (typeof sessions)[number]) => void;
  const held = new Promise<(typeof sessions)[number]>((resolve) => {
    release = resolve;
  });
  store.getSession.mockImplementation((id: string) =>
    id === sessions[1].id
      ? held
      : Promise.resolve(sessions.find((session) => session.id === id) ?? null),
  );
  const lifecycle = await import("./appLifecycle");
  const restored = (await lifecycle.loadResumedWorkspace())!;
  const state = await import("../../features/sessions/model/sessionsStore");
  state.resetSessionsStore(restored.sessions);
  const detach = lifecycle.setQuitWorkspace(
    state.getSessions,
    () => restored.tabs,
    () => restored.activeTabId,
    () => restored.projectCwd,
    () => [],
    () => new Map(),
    vi.fn(),
  );
  const changed = [{ id: "new", role: "user" as const, text: "New state" }];
  state.setSessions((values) =>
    values.map((session) =>
      session.id === sessions[1].id ? { ...session, blocks: changed } : session,
    ),
  );
  try {
    release(sessions[1]);
    await vi.waitFor(() => expect(store.getSession).toHaveBeenCalledTimes(10));
    expect(state.getSessions().find((session) => session.id === sessions[1].id)?.blocks).toBe(
      changed,
    );
  } finally {
    release(sessions[1]);
    detach();
  }
});

it("reports a deferred history timeout without overwriting a newly restored queue", async () => {
  vi.useFakeTimers();
  const sessions = savedWorkspace();
  let release!: (session: (typeof sessions)[number]) => void;
  const held = new Promise<(typeof sessions)[number]>((resolve) => {
    release = resolve;
  });
  store.getSession.mockImplementation((id: string) =>
    id === sessions[1].id
      ? held
      : Promise.resolve(sessions.find((session) => session.id === id) ?? null),
  );
  const lifecycle = await import("./appLifecycle");
  const restored = (await lifecycle.loadResumedWorkspace())!;
  const state = await import("../../features/sessions/model/sessionsStore");
  state.resetSessionsStore(restored.sessions);
  const detach = lifecycle.setQuitWorkspace(
    state.getSessions,
    () => restored.tabs,
    () => restored.activeTabId,
    () => restored.projectCwd,
    () => [],
    () => new Map(),
    vi.fn(),
  );
  const queue = [{ id: "q", text: "Keep this follow-up", attachments: [] }];
  state.setSessions((values) =>
    values.map((session) =>
      session.id === sessions[1].id ? { ...session, queuedMessages: queue } : session,
    ),
  );
  try {
    await vi.advanceTimersByTimeAsync(10_000);
    const pending = state.getSessions().find((session) => session.id === sessions[1].id);
    expect(pending?.queuedMessages).toBe(queue);
    expect(pending?.historyLoadError).toContain("Earlier messages could not be loaded");
  } finally {
    release(sessions[1]);
    detach();
    vi.useRealTimers();
  }
});

it("retries deferred local hydration once after a local Host update interruption", async () => {
  const sessions = savedWorkspace();
  let failedOnce = false;
  store.getSession.mockImplementation(async (id: string) => {
    if (id === sessions[1].id && !failedOnce) {
      failedOnce = true;
      throw new Error(
        "Machine is unreachable. This app is updating bycoda Host on this computer; it answers again in about a minute.",
      );
    }
    return sessions.find((session) => session.id === id) ?? null;
  });
  const lifecycle = await import("./appLifecycle");
  const restored = (await lifecycle.loadResumedWorkspace())!;
  const state = await import("../../features/sessions/model/sessionsStore");
  state.resetSessionsStore(restored.sessions);
  const detach = lifecycle.setQuitWorkspace(
    state.getSessions,
    () => restored.tabs,
    () => restored.activeTabId,
    () => restored.projectCwd,
    () => [],
    () => new Map(),
    vi.fn(),
  );
  try {
    await vi.waitFor(() =>
      expect(state.getSessions().find((session) => session.id === sessions[1].id)?.blocks).toBe(
        sessions[1].blocks,
      ),
    );
    const hydrated = state.getSessions().find((session) => session.id === sessions[1].id);
    expect(hydrated?.historyLoading).not.toBe(true);
    expect(hydrated?.historyLoadError).toBeUndefined();
  } finally {
    detach();
  }
});

it("batches deferred inactive-tab hydration into bounded shell commits", async () => {
  const sessions = savedWorkspace(40);
  const lifecycle = await import("./appLifecycle");
  const restored = (await lifecycle.loadResumedWorkspace())!;
  const state = await import("../../features/sessions/model/sessionsStore");
  state.resetSessionsStore(restored.sessions);
  let shellNotifications = 0;
  const unsubscribe = state.subscribeShell(() => {
    shellNotifications += 1;
  });
  const detach = lifecycle.setQuitWorkspace(
    state.getSessions,
    () => restored.tabs,
    () => restored.activeTabId,
    () => restored.projectCwd,
    () => [],
    () => new Map(),
    vi.fn(),
  );
  try {
    await vi.waitFor(() =>
      expect(state.getSessions().every((session) => !session.historyLoading)).toBe(true),
    );
    expect(state.getSessions().length).toBe(sessions.length);
    expect(state.getSessions().at(-1)?.blocks).toBe(sessions.at(-1)?.blocks);
    // 39 inactive tabs hydrated via deferred reads must batch instead of triggering 39 root shell commits.
    expect(shellNotifications).toBeLessThanOrEqual(4);
  } finally {
    unsubscribe();
    detach();
  }
});
