import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  leafIds,
  newFileTab,
  newTab,
  openEditorTab,
  newTerminalFile,
  openTerminalTab,
} from "../../workspace/model/layout";
import { newSession, type Session } from "./session";
import type { SessionWorkspaceRemoval } from "./sessionWorkspaceLifecycle";
import { createSessionRemover } from "./sessionRemoval";

const mocks = vi.hoisted(() => ({
  archive: vi.fn(async (_id: string, _archived: boolean) => {}),
  remove: vi.fn(async (_id: string) => {}),
  forget: vi.fn(async (_harness: string, _id: string) => {}),
}));
vi.mock("../data/sessionStore", () => ({
  setSessionArchived: mocks.archive,
  deleteSession: mocks.remove,
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  forgetHarnessSession: mocks.forget,
}));
beforeEach(() => {
  mocks.archive.mockReset().mockResolvedValue(undefined);
  mocks.remove.mockReset().mockResolvedValue(undefined);
  mocks.forget.mockReset().mockResolvedValue(undefined);
});

const storage = (mode: "archive" | "delete") => (mode === "archive" ? mocks.archive : mocks.remove);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(mode: "archive" | "delete") {
  const closing: Session = {
    ...newSession("cursor", "/tmp/project"),
    busy: true,
    blocks: [
      { id: "user", role: "user", text: "hello" },
      { id: "answer", role: "assistant", text: "partial", streaming: true },
    ],
    queuedMessages: [{ id: "queued", text: "next", attachments: [] }],
    queueStatus: "active",
  };
  const other = newSession("cursor", "/tmp/project");
  let state = {
    tabs: [newTab(closing.id), newTab(other.id)],
    sessions: [closing, other],
    activeTabId: "",
    dirtyFiles: new Set<string>(),
  };
  state.activeTabId = state.tabs[0].id;
  const confirmClose = vi.fn(async (): Promise<boolean | { stopRunId: string }> => true);
  const stop = vi.fn(async (_id: string, _review: { stopRunId?: string }) => {});
  const progress = vi.fn();
  const warn = vi.fn();
  const stoppedSessions: Session[] = [];
  const commit = vi.fn((removal: SessionWorkspaceRemoval) => {
    state = { ...state, ...removal };
  });
  return {
    closing,
    other,
    read: () => state,
    write: (next: typeof state) => {
      state = next;
    },
    confirmClose,
    stop,
    progress,
    warn,
    stoppedSessions,
    commit,
    run: () => {
      const remover = createSessionRemover({
        mode,
        replacement: { cwd: "/tmp/project", harness: "cursor" },
        workspace: {
          snapshot: () => state,
          apply: (change) => {
            if (change.type === "orchestrationReleased") return;
            if (change.type === "removed") {
              commit(change.removal);
              return;
            }
            stoppedSessions.push(change.session);
            state = {
              ...state,
              sessions: state.sessions.map((session) =>
                session.id === change.session.id ? change.session : session,
              ),
            };
          },
        },
        confirm: confirmClose,
        stop,
        onProgress: progress,
        onWarning: warn,
      });
      return remover.remove(closing.id);
    },
  };
}

describe.each(["archive", "delete"] as const)("%s lifecycle", (mode) => {
  it("reports the pending step while shutdown is blocked and does not remove early", async () => {
    const f = fixture(mode);
    const shutdown = deferred();
    f.stop.mockImplementation(() => shutdown.promise);
    const pending = f.run();
    await vi.waitFor(() => expect(f.stop).toHaveBeenCalled());
    expect(f.progress).toHaveBeenLastCalledWith("stopping");
    expect(f.commit).not.toHaveBeenCalled();
    shutdown.resolve();
    expect(await pending).toBe(true);
    expect(f.progress.mock.calls.map(([stage]) => stage)).toEqual(
      mode === "delete"
        ? ["stopping", "provider", "checkpoint", "deleting"]
        : ["stopping", "checkpoint"],
    );
  });

  it("does not announce shutdown or deletion after confirmation is cancelled", async () => {
    const f = fixture(mode);
    f.confirmClose.mockResolvedValue(false);
    expect(await f.run()).toBe(false);
    expect(f.progress).not.toHaveBeenCalled();
    expect(f.stop).not.toHaveBeenCalled();
  });

  it("creates the replacement session behind the removal interface", async () => {
    const f = fixture(mode);
    const onlyTab = f.read().tabs[0];
    f.write({
      ...f.read(),
      tabs: [onlyTab],
      sessions: [f.closing],
      activeTabId: onlyTab.id,
    });

    expect(await f.run()).toBe(true);
    expect(f.read().sessions).toHaveLength(1);
    expect(f.read().sessions[0]).toMatchObject({
      cwd: "/tmp/project",
      harness: "cursor",
      blocks: [],
    });
    expect(f.read().sessions[0].id).not.toBe(f.closing.id);
    expect(leafIds(f.read().tabs[0].layout)).toEqual([f.read().sessions[0].id]);
  });

  it("preserves another agent's completion, new tabs, and focus across both waits", async () => {
    const f = fixture(mode);
    const confirm = deferred();
    const saving = deferred();
    f.confirmClose.mockImplementation(async () => {
      await confirm.promise;
      return true;
    });
    storage(mode).mockImplementation(async () => {
      await saving.promise;
      return undefined;
    });
    const pending = f.run();
    const updated = {
      ...f.other,
      busy: false,
      blocks: [{ id: "done", role: "assistant" as const, text: "finished" }],
    };
    f.write({ ...f.read(), sessions: [f.closing, updated] });
    confirm.resolve();
    await vi.waitFor(() => expect(storage(mode)).toHaveBeenCalled());
    const added = newSession("cursor", "/tmp/project");
    const addedTab = newTab(added.id);
    f.write({
      ...f.read(),
      tabs: [...f.read().tabs, addedTab],
      sessions: [...f.read().sessions, added],
      activeTabId: addedTab.id,
    });
    saving.resolve();
    await pending;
    expect(f.read().sessions).toEqual([updated, added]);
    expect(f.read().activeTabId).toBe(addedTab.id);
    expect(f.read().tabs.map((tab) => tab.id)).toContain(addedTab.id);
  });

  it("retains a stopped session and paused queue when storage fails", async () => {
    const f = fixture(mode);
    mocks.archive.mockRejectedValue(new Error("disk unavailable"));
    mocks.remove.mockRejectedValue(new Error("disk unavailable"));
    await expect(f.run()).rejects.toThrow("disk unavailable");
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.read().sessions[0]).toMatchObject({
      busy: false,
      queueStatus: "paused",
    });
    expect(f.read().sessions[0].blocks[1].streaming).toBeFalsy();
    expect(f.read().tabs).toHaveLength(2);
  });

  it("keeps the running session and queue unchanged when Stop fails", async () => {
    const f = fixture(mode);
    f.stop.mockRejectedValue(new Error("cancel failed"));
    await expect(f.run()).rejects.toThrow("cancel failed");
    expect(f.commit).not.toHaveBeenCalled();
    expect(storage(mode)).not.toHaveBeenCalled();
    expect(f.stoppedSessions).toEqual([]);
    expect(f.read().sessions[0]).toMatchObject({ busy: true, queueStatus: "active" });
  });

  it("passes only an explicitly confirmed Host turn to Stop for a closed chat", async () => {
    const f = fixture(mode);
    f.write({ ...f.read(), tabs: f.read().tabs.slice(1), sessions: [f.other] });
    f.confirmClose.mockResolvedValue({ stopRunId: "reviewed" });
    expect(await f.run()).toBe(true);
    expect(f.stop).toHaveBeenCalledWith(f.closing.id, { stopRunId: "reviewed" });
    expect(storage(mode)).toHaveBeenCalledOnce();
  });

  it("does not mark a Host tab stopped if the Host still owns its turn", async () => {
    const f = fixture(mode);
    f.confirmClose.mockResolvedValue({ stopRunId: "reviewed" });
    storage(mode).mockRejectedValue(new Error("Still running"));
    await expect(f.run()).rejects.toThrow("Still running");
    expect(f.stoppedSessions).toEqual([]);
    expect(f.read().sessions[0]).toMatchObject({ busy: true, queueStatus: "active" });
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("does not stop or write anything if confirmation is declined", async () => {
    const f = fixture(mode);
    f.confirmClose.mockResolvedValue(false);
    expect(await f.run()).toBe(false);
    expect(f.stop).not.toHaveBeenCalled();
    expect(storage(mode)).not.toHaveBeenCalled();
    expect(f.read().sessions[0].busy).toBe(true);
  });

  it("keeps files that become dirty while storage is pending", async () => {
    const f = fixture(mode);
    const file = newFileTab("/tmp/project/new.ts", "/tmp/project");
    f.write({
      ...f.read(),
      tabs: [openEditorTab(f.read().tabs[0], file, { pin: true }), f.read().tabs[1]],
    });
    storage(mode).mockImplementation(async () => {
      f.write({ ...f.read(), dirtyFiles: new Set([file.id]) });
      return undefined;
    });
    await f.run();
    expect(f.read().sessions.map((s) => s.id)).not.toContain(f.closing.id);
    expect(f.read().tabs[0].editorPanes[0].files).toContain(file);
    expect(leafIds(f.read().tabs[0].layout)).not.toContain(f.closing.id);
    expect(f.commit.mock.calls[0][0].closedTabs).toEqual([]);
  });

  it("keeps a terminal opened while confirmation is pending", async () => {
    const f = fixture(mode);
    const terminal = newTerminalFile("/tmp/project");
    f.confirmClose.mockImplementation(async () => {
      f.write({
        ...f.read(),
        tabs: [openTerminalTab(f.read().tabs[0], terminal), f.read().tabs[1]],
      });
      return true;
    });
    await f.run();
    expect(f.read().tabs[0].terminalPanes[0].files).toContain(terminal);
    expect(f.commit.mock.calls[0][0].closedTabs).toEqual([]);
  });
});

it("deletes the conversation and reports structured provider-cleanup warning when provider release fails", async () => {
  const f = fixture("delete");
  mocks.forget.mockRejectedValueOnce(new Error("EPERM: process busy"));
  expect(await f.run()).toBe(true);
  expect(mocks.remove).toHaveBeenCalledOnce();
  expect(f.warn).toHaveBeenCalledExactlyOnceWith({
    kind: "provider-cleanup",
    detail: "EPERM: process busy",
  });
});
