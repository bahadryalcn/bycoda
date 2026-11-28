import { afterEach, describe, expect, it, vi } from "vitest";

// Every case re-imports the whole store graph (`vi.resetModules`), which exceeds 5 s on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
// This suite exercises Native persistence ordering; Host owner admission has
// independent coverage in hostSessionStoreBoundary.test.ts.
vi.mock("../../connections/model/sessionExecutionBinding", async (original) => ({
  ...(await original<typeof import("../../connections/model/sessionExecutionBinding")>()),
  flushHostSessionBindings: vi.fn(async () => {}),
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function loadStore() {
  vi.resetModules();
  return import("./sessionStore");
}

function session(id: string) {
  return {
    id,
    cwd: "/tmp/project",
    harness: "cursor" as const,
    model: "",
    modelSettings: {},
    runtimeMode: "supervised" as const,
    title: "",
    blocks: [{ id: "user", role: "user" as const, text: "hello" }],
    busy: true,
  };
}

afterEach(() => {
  vi.useRealTimers();
  mocks.invoke.mockReset();
});

/** A failed compare-and-swap also re-reads the stored stamp (`session_get_page`); these
 * tests are about the write order, so that read is left out of the comparison. */
const lastUpsert = () =>
  mocks.invoke.mock.calls.filter(([command]) => command === "session_upsert").at(-1);

describe("session persistence concurrency", () => {
  it("checks exact deleted layout IDs without hydrating their transcript", async () => {
    const { isSessionDeleted, listDeletedSessionIds } = await loadStore();
    mocks.invoke.mockResolvedValue(["gone"]);
    expect(await listDeletedSessionIds(["gone", "kept"])).toEqual(["gone"]);
    expect(isSessionDeleted("gone")).toBe(true);
    expect(isSessionDeleted("kept")).toBe(false);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("session_deleted_ids", {
      sessionIds: ["gone", "kept"],
    });
  });

  it("notifies subscribers once when a read confirms a deleted conversation", async () => {
    const { getSession, getDeletedSessionsRevision, subscribeDeletedSessions } = await loadStore();
    const listener = vi.fn();
    const unsubscribe = subscribeDeletedSessions(listener);
    const before = getDeletedSessionsRevision();
    mocks.invoke.mockRejectedValue("Session was deleted");
    expect(await getSession("other-window")).toBeNull();
    expect(await getSession("other-window")).toBeNull();
    expect(listener).toHaveBeenCalledOnce();
    expect(getDeletedSessionsRevision()).toBe(before + 1);
    unsubscribe();
  });

  it("does not treat unreadable deletion status as an empty result", async () => {
    const { listDeletedSessionIds } = await loadStore();
    mocks.invoke.mockResolvedValue(undefined);
    await expect(listDeletedSessionIds(["unknown"])).rejects.toThrow(
      "Deleted conversation status could not be verified.",
    );
  });
  it.each(["Session was deleted", new Error("Session was deleted")])(
    "keeps native deleted-read confirmation separate from an absent blank draft: %s",
    async (error) => {
      const { getSession, isSessionDeleted, upsertSession } = await loadStore();
      mocks.invoke.mockRejectedValueOnce(error);
      expect(await getSession("native-deleted")).toBeNull();
      expect(isSessionDeleted("native-deleted")).toBe(true);
      mocks.invoke.mockClear();
      expect(await upsertSession(session("native-deleted"))).toBeNull();
      expect(mocks.invoke).not.toHaveBeenCalled();

      mocks.invoke.mockResolvedValue(null);
      expect(await getSession("blank-draft")).toBeNull();
      expect(isSessionDeleted("blank-draft")).toBe(false);
    },
  );
  it("keeps explicit deletion final when stale snapshots arrive after one minute", async () => {
    const { deleteSession, getSession, setSessionQueue, upsertSession } = await loadStore();
    mocks.invoke.mockResolvedValue(undefined);
    vi.useFakeTimers();
    await deleteSession("deleted");
    await vi.advanceTimersByTimeAsync(120_000);
    mocks.invoke.mockClear();

    expect(await upsertSession(session("deleted"))).toBeNull();
    expect(await getSession("deleted")).toBeNull();
    await setSessionQueue("deleted", []);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("does not return a stale read that completed after explicit deletion", async () => {
    const reading = deferred<unknown>();
    const { deleteSession, getSession } = await loadStore();
    mocks.invoke.mockImplementation((command: string) =>
      command === "session_get" ? reading.promise : Promise.resolve(undefined),
    );
    const result = getSession("deleted-during-read");
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("session_get", {
        sessionId: "deleted-during-read",
      }),
    );
    await deleteSession("deleted-during-read");
    reading.resolve({ ...session("deleted-during-read"), createdAt: 1, updatedAt: 1 });
    expect(await result).toBeNull();
  });

  it("reports whether the stored transcript already holds every block of a copy", async () => {
    const { storeCoversSession } = await loadStore();
    const stored = {
      ...session("advanced"),
      blocks: [
        { id: "user", role: "user", text: "hello" },
        { id: "reply", role: "assistant", text: "newer elsewhere" },
      ],
      createdAt: 1,
      updatedAt: 2,
    };
    mocks.invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "session_get" ? stored : undefined),
    );
    const copy = { ...session("advanced"), busy: false };
    expect(await storeCoversSession(copy)).toBe(true);
    const unique = { id: "local-only", role: "user" as const, text: "typed here" };
    expect(await storeCoversSession({ ...copy, blocks: [...copy.blocks, unique] })).toBe(false);
    mocks.invoke.mockResolvedValue(null);
    expect(await storeCoversSession(copy)).toBe(false);
  });

  it("passes original dates for a newly adopted row without changing ordinary saves", async () => {
    const { upsertSession } = await loadStore();
    mocks.invoke.mockResolvedValue(null);
    await upsertSession(session("adopted"), { createdAt: 100, updatedAt: 200 });
    expect(lastUpsert()).toEqual([
      "session_upsert",
      expect.objectContaining({
        session: expect.objectContaining({ id: "adopted", createdAt: 100, updatedAt: 200 }),
      }),
    ]);
    await upsertSession(session("ordinary"));
    const payload = lastUpsert()![1].session;
    expect(payload).not.toHaveProperty("createdAt");
    expect(payload).not.toHaveProperty("updatedAt");
  });

  it("writes an explicitly cleared empty transcript instead of leaving old history on disk", async () => {
    const { upsertClearedSession, upsertSession } = await loadStore();
    const cleared = { ...session("cleared"), busy: false, blocks: [] };
    mocks.invoke.mockResolvedValue({ ...cleared, createdAt: 1, updatedAt: 2 });
    expect(await upsertSession(cleared)).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
    await upsertClearedSession(cleared);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "session_upsert",
      expect.objectContaining({
        session: expect.objectContaining({ id: "cleared", blocks: [] }),
      }),
    );
    expect(mocks.invoke.mock.calls[0][1].session.providerSessionId).toBeUndefined();
  });

  it("drains worker writes before deleting a lead and strips ownership from later snapshots", async () => {
    const firstWrite = deferred<unknown>();
    const commands: string[] = [];
    mocks.invoke.mockImplementation((command: string) => {
      if (command !== "session_get" && command !== "session_get_page") commands.push(command);
      return command === "session_upsert" && commands.length === 1
        ? firstWrite.promise
        : Promise.resolve();
    });
    const { deleteSession, upsertSession } = await loadStore();
    const worker = { ...session("worker"), orchestrationLeadId: "lead" };
    const writing = upsertSession(worker);
    await vi.waitFor(() => expect(commands).toEqual(["session_upsert"]));
    const queued = upsertSession(worker);
    const deleting = deleteSession("lead");
    expect(commands).toEqual(["session_upsert"]);
    firstWrite.resolve(undefined);
    await Promise.all([writing, queued, deleting]);
    expect(commands).toEqual(["session_upsert", "session_upsert", "session_delete"]);
    await upsertSession(worker);
    for (const [, args] of mocks.invoke.mock.calls
      .slice(1)
      .filter(([command]) => command === "session_upsert")) {
      expect(args.session.blocks[0].orchestrationLeadId).toBeUndefined();
    }
  });

  it("serializes deletion after an active write and drops a queued late upsert", async () => {
    const firstWrite = deferred<unknown>();
    const commands: string[] = [];
    mocks.invoke.mockImplementation((command: string) => {
      commands.push(command);
      if (command === "session_upsert") return firstWrite.promise;
      return Promise.resolve();
    });
    const { deleteSession, upsertSession } = await loadStore();

    const writing = upsertSession(session("s1"));
    await vi.waitFor(() => expect(commands).toEqual(["session_upsert"]));
    const lateWrite = upsertSession({ ...session("s1"), title: "late" });
    const deleting = deleteSession("s1");

    expect(commands).toEqual(["session_upsert"]);
    firstWrite.resolve({
      id: "s1",
      cwd: "/tmp/project",
      harness: "cursor",
      model: "",
      runtimeMode: "supervised",
      title: "",
      createdAt: 1,
      updatedAt: 1,
    });
    await Promise.all([writing, lateWrite, deleting]);

    expect(commands).toEqual(["session_upsert", "session_delete"]);
  });

  it("discards a draft-only record before reusing its open session id", async () => {
    const firstWrite = deferred<unknown>();
    const commands: string[] = [];
    mocks.invoke.mockImplementation((command: string) => {
      if (command !== "session_get" && command !== "session_get_page") commands.push(command);
      if (commands.length === 1) return firstWrite.promise;
      return Promise.resolve({
        id: "s1",
        cwd: "/tmp/project",
        harness: "cursor",
        model: "",
        runtimeMode: "supervised",
        title: "",
        createdAt: 1,
        updatedAt: 1,
      });
    });
    const { discardDraftSessionRecord, upsertSession } = await loadStore();

    const draftWrite = upsertSession(session("s1"));
    await vi.waitFor(() => expect(commands).toEqual(["session_upsert"]));
    const discarding = discardDraftSessionRecord("s1");
    const laterTurn = upsertSession({ ...session("s1"), title: "later" });

    firstWrite.resolve(undefined);
    await Promise.all([draftWrite, discarding, laterTurn]);
    expect(commands).toEqual(["session_upsert", "session_delete", "session_upsert"]);
  });

  it("drains queued saves before detaching a removed worktree", async () => {
    const firstWrite = deferred<unknown>();
    mocks.invoke.mockReturnValueOnce(firstWrite.promise).mockResolvedValue(undefined);
    const { flushSessionWrites, upsertSession } = await loadStore();
    const active = upsertSession(session("s1"));
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledOnce());
    const queued = upsertSession({ ...session("s1"), title: "latest" });
    let flushed = false;
    const flushing = flushSessionWrites().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    firstWrite.resolve(undefined);
    await Promise.all([active, queued, flushing]);
    expect(
      mocks.invoke.mock.calls.filter(([command]) => command === "session_upsert"),
    ).toHaveLength(2);
    expect(flushed).toBe(true);
  });

  it("archives only after the final active-turn snapshot is durable", async () => {
    const firstWrite = deferred<unknown>();
    const commands: string[] = [];
    mocks.invoke.mockImplementation((command: string) => {
      commands.push(command);
      if (command === "session_upsert" && commands.length === 1) {
        return firstWrite.promise;
      }
      return Promise.resolve({
        id: "s1",
        cwd: "/tmp/project",
        harness: "cursor",
        model: "",
        runtimeMode: "supervised",
        title: "",
        createdAt: 1,
        updatedAt: 1,
      });
    });
    const { setSessionArchived, upsertSession } = await loadStore();

    const writing = upsertSession(session("s1"));
    await vi.waitFor(() => expect(commands).toEqual(["session_upsert"]));
    const finalSnapshot = upsertSession({
      ...session("s1"),
      blocks: [
        { id: "user", role: "user", text: "hello" },
        { id: "assistant", role: "assistant", text: "final buffered output" },
      ],
    });
    const archiving = setSessionArchived("s1", true);

    expect(commands).toEqual(["session_upsert"]);
    firstWrite.resolve({
      id: "s1",
      cwd: "/tmp/project",
      harness: "cursor",
      model: "",
      runtimeMode: "supervised",
      title: "",
      createdAt: 1,
      updatedAt: 1,
    });
    await Promise.all([writing, finalSnapshot, archiving]);

    expect(commands).toEqual(["session_upsert", "session_upsert", "session_set_archived"]);
    expect(mocks.invoke.mock.calls[1]?.[1]).toMatchObject({
      session: {
        blocks: [{ text: "hello" }, { text: "final buffered output" }],
      },
    });
  });
});

describe("guarded session save", () => {
  it("waits for a missing-row native acknowledgement before accepting an empty Room conversation", async () => {
    let release!: (value: unknown) => void;
    mocks.invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { createRoomSession } = await loadStore();
    const empty = { ...session("room-create"), blocks: [] };
    const creation = createRoomSession(empty as never);
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "session_upsert",
        expect.objectContaining({ expectMissing: true }),
      ),
    );
    let settled = false;
    void creation.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release({ id: "room-create", cwd: empty.cwd, updatedAt: 1, transcriptRevision: 1 });
    await expect(creation).resolves.toMatchObject({ id: "room-create" });
  });
  it("does not report Room creation accepted after an unknown native write", async () => {
    mocks.invoke.mockResolvedValue(null);
    const { createRoomSession } = await loadStore();
    await expect(
      createRoomSession({ ...session("room-unknown"), blocks: [] } as never),
    ).rejects.toThrow("Room conversation creation outcome is unknown");
  });
  it("persists the original Room draft with its request identity", async () => {
    mocks.invoke.mockResolvedValue({
      id: "room-draft",
      cwd: "/repo",
      updatedAt: 1,
      transcriptRevision: 1,
    });
    const { createRoomSession } = await loadStore();
    const draft = {
      ...session("room-draft"),
      blocks: [
        { id: "draft", role: "user", draft: true, text: "unsent", appRequestId: "original" },
      ],
    };
    await createRoomSession(draft as never);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "session_upsert",
      expect.objectContaining({
        expectMissing: true,
        session: expect.objectContaining({
          blocks: [
            expect.objectContaining({ draft: true, text: "unsent", appRequestId: "original" }),
          ],
        }),
      }),
    );
  });
  it("writes only while the stored updatedAt is the one the caller read", async () => {
    let stored = 10;
    const writes: unknown[] = [];
    mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command !== "session_upsert") throw new Error(command);
      // The Rust command does the compare-and-swap; mirror its contract.
      if (args?.expectedUpdatedAt !== stored) return null;
      writes.push(args);
      return { id: "s", updatedAt: ++stored };
    });
    const { upsertSessionIfUnchanged } = await loadStore();
    expect(await upsertSessionIfUnchanged(session("s") as never, 10)).toBe(true);
    // Another window wrote in between: the caller's stamp is now old.
    expect(await upsertSessionIfUnchanged(session("s") as never, 10)).toBe(false);
    expect(writes).toHaveLength(1);
  });

  it("asks the store to require a missing row for a null expectation", async () => {
    mocks.invoke.mockResolvedValue(null);
    const { upsertSessionIfUnchanged } = await loadStore();
    expect(await upsertSessionIfUnchanged(session("s") as never, null)).toBe(false);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "session_upsert",
      expect.objectContaining({ expectMissing: true }),
    );
  });
});
