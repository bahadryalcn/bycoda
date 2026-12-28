import { expect, it, vi } from "vitest";
import { handleSessionsRpc } from "./rpc-sessions";
import { ownerDeviceActivity } from "../desktop/desktop-voice-activity";

type Gate = { promise: Promise<unknown>; resolve: (value: unknown) => void };

function gate(): Gate {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => (resolve = done));
  return { promise, resolve };
}

it("starts the independent desktop heartbeat parts together and keeps the result shape", async () => {
  const started: string[] = [];
  const gates = { inbox: gate(), hostPush: gate() };
  const waitFor = (name: keyof typeof gates) => {
    started.push(name);
    return gates[name].promise;
  };
  const dependencies = {
    desktop: { live: { beat: () => ({ commands: [{ id: "live" }] }) } },
    pushNotifications: {
      desktopPresence: () => undefined,
      ownedEvents: () => waitFor("hostPush"),
    },
    withinBeat: (work: () => Promise<unknown>) => work(),
    remoteActivity: { since: () => ({ seq: 0, events: [], reset: true }) },
    providerInbox: { beat: () => waitFor("inbox") },
    hostNotes: { revision: 7 },
    sessionReminders: { revision: 11 },
    sessionQueues: { changesSince: () => ({ seq: 3 }) },
  };
  const request = {
    input: { method: "sessions.desktopLive" },
    params: { clientId: "win1", queueSeq: 2, inbox: [] },
    tokenHash: "token-hash",
    domainContext: {},
    result: undefined as unknown,
  };
  const done = handleSessionsRpc(dependencies as never, request as never);
  // Every part is already waiting on its store read before any of them resolves.
  await new Promise((resolve) => setImmediate(resolve));
  expect(started.sort()).toEqual(["hostPush", "inbox"]);
  gates.inbox.resolve({ jobs: [], acked: ["m1"] });
  gates.hostPush.resolve([]);
  await done;
  expect(request.result).toEqual({
    commands: [{ id: "live" }],
    hostPush: [],
    inbox: { jobs: [], acked: ["m1"] },
    notesRevision: 7,
    remindersRevision: 11,
    queues: { seq: 3 },
    activity: { seq: 0, events: [], reset: true },
  });
});

it("refuses to delete or archive a crew-managed session with the crew message", async () => {
  const store = {
    db: {
      prepare: () => ({
        get: async (...args: unknown[]) =>
          args[0] === "lead-session" ? { run_id: "run" } : undefined,
      }),
    },
  };
  const dependencies = { engine: { store } };
  const message = "This conversation is managed by a crew. Stop or delete the work from Crews.";
  await expect(
    handleSessionsRpc(
      dependencies as never,
      {
        input: { method: "sessions.delete" },
        params: { sessionId: "lead-session", projectId: "p1" },
      } as never,
    ),
  ).rejects.toThrow(message);
  await expect(
    handleSessionsRpc(
      dependencies as never,
      {
        input: { method: "sessions.update" },
        params: { sessionId: "lead-session", projectId: "p1", archived: true },
      } as never,
    ),
  ).rejects.toMatchObject({ code: "crew_managed_session" });
});

it("refuses to delete a chat with an open Orchestrator epic before anything stops", async () => {
  const store = {
    db: {
      prepare: (sql: string) => ({
        get: async () => (sql.includes("FROM goals") ? { found: 1 } : undefined),
      }),
    },
  };
  const withRetiredProviderWriterForDeletion = vi.fn();
  await expect(
    handleSessionsRpc(
      { engine: { store, withRetiredProviderWriterForDeletion } } as never,
      {
        input: { method: "sessions.delete" },
        params: { sessionId: "chat", projectId: "p1" },
      } as never,
    ),
  ).rejects.toThrow("This chat has an open epic.");
  expect(withRetiredProviderWriterForDeletion).not.toHaveBeenCalled();
});

it("refuses a new Git rewind with an open Orchestrator epic, but lets a started one finish", async () => {
  const apply = vi.fn(async () => "finished");
  const plan = vi.fn();
  const run = (method: string, existing: unknown) => {
    const request = {
      input: { method },
      params: { workspaceId: "w", sessionId: "chat", idempotencyKey: "key" },
      result: undefined as unknown,
    };
    const dependencies = {
      workspaceForOwnerRpc: async () => ({ id: "w", owner: { kind: "session", id: "chat" } }),
      inHost: async () => true,
      managed: {
        exactGitRewind: { enabled: async () => true },
        rewind: { plan, apply, undo: vi.fn() },
      },
      managedWorkspaces: { findOperation: async () => existing },
      engine: {
        store: {
          assertAuthority: async () => undefined,
          db: { prepare: () => ({ get: async () => ({ found: 1 }) }) },
        },
      },
    };
    return handleSessionsRpc(dependencies as never, request as never).then(() => request.result);
  };
  await expect(run("sessions.rewind.plan", null)).rejects.toThrow("open epic");
  await expect(run("sessions.rewind.apply", null)).rejects.toThrow("open epic");
  expect(plan).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  const started = { kind: "rewind", phase: "prepared" };
  await expect(run("sessions.rewind.apply", started)).resolves.toBe("finished");
});

it("bounds optional push ownership lookup while answering the desktop heartbeat", async () => {
  const hostPush = gate();
  const bounded = vi.fn((work: () => Promise<unknown>, fallback: unknown) => {
    const pending = work();
    return Promise.race([pending, Promise.resolve(fallback)]);
  });
  const dependencies = {
    desktop: { live: { beat: () => ({ commands: [] }) } },
    pushNotifications: { desktopPresence: () => undefined, ownedEvents: () => hostPush.promise },
    withinBeat: bounded,
    providerInbox: { beat: async () => ({ jobs: [], acked: [] }) },
    hostNotes: { revision: 0 },
    sessionReminders: { revision: 0 },
    sessionQueues: { changesSince: () => ({ seq: 0 }) },
    remoteActivity: { since: () => ({ seq: 0, events: [] }) },
  };
  const request = {
    input: { method: "sessions.desktopLive" },
    params: {},
    domainContext: {},
    result: undefined as unknown,
  };
  const done = handleSessionsRpc(dependencies as never, request as never);
  await new Promise((resolve) => setImmediate(resolve));
  const result = request.result;
  hostPush.resolve([]);
  await done;
  expect(result).toMatchObject({ commands: [] });
});

it("records owner activity from a focused window so an unreadable computer reads present", async () => {
  const refreshPresenceSoon = vi.fn();
  const dependencies = {
    desktop: { live: { beat: () => ({ commands: [] }) } },
    pushNotifications: { desktopPresence: () => undefined, ownedEvents: async () => [] },
    withinBeat: (work: () => Promise<unknown>) => work(),
    providerInbox: { beat: async () => ({ jobs: [], acked: [] }) },
    hostNotes: { revision: 0 },
    sessionReminders: { revision: 0 },
    sessionQueues: { changesSince: () => ({ seq: 0 }) },
    remoteActivity: { since: () => ({ seq: 0, events: [] }) },
    assistant: { refreshPresenceSoon },
  };
  // An unreadable computer (no presence reader) reads away until owner activity is recorded.
  // Vitest isolates modules per file, so the recorded activity does not leak into other files.
  const unreadable = { supported: false, locked: true };
  expect(ownerDeviceActivity.apply(unreadable)).toEqual(unreadable);
  await handleSessionsRpc(
    dependencies as never,
    {
      input: { method: "sessions.desktopLive" },
      params: { clientId: "linux1", userActive: true },
      domainContext: {},
      result: undefined,
    } as never,
  );
  expect(refreshPresenceSoon).toHaveBeenCalledOnce();
  expect(ownerDeviceActivity.apply(unreadable)).toMatchObject({ supported: true, locked: false });
});

it("rejects a sync push over the op limit before opening a store transaction", async () => {
  const transaction = vi.fn(async () => {
    throw new Error("transaction reached");
  });
  const dependencies = { engine: { store: { transaction } } };
  const op = { table: "projects", id: "p1", baseRev: 0, value: null };
  const oversized = {
    input: { method: "sync.push" },
    params: { ops: Array.from({ length: 101 }, () => op) },
    domainContext: {},
    result: undefined as unknown,
  };
  await expect(handleSessionsRpc(dependencies as never, oversized as never)).rejects.toThrow(
    "Too many sync ops",
  );
  expect(transaction).not.toHaveBeenCalled();

  const atLimit = {
    ...oversized,
    params: { ops: Array.from({ length: 100 }, () => op) },
  };
  await expect(handleSessionsRpc(dependencies as never, atLimit as never)).rejects.toThrow(
    "transaction reached",
  );
  expect(transaction).toHaveBeenCalledTimes(1);
});

it("accepts a registered alias for an update but refuses a different project", async () => {
  const updateSession = vi.fn(async () => ({}));
  const store = {
    assertAuthority: async () => {},
    session: async () => ({ projectId: "current" }),
    sameProject: async (a: string, b: string) => a === "current" && b === "alias",
  };
  const update = (projectId: string) =>
    handleSessionsRpc(
      { engine: { store, updateSession } } as never,
      {
        input: { method: "sessions.update" },
        params: { sessionId: "s1", projectId, unread: false },
      } as never,
    );
  await update("alias");
  await expect(update("other")).rejects.toThrow("Session does not belong to this project");
  expect(updateSession).toHaveBeenCalledExactlyOnceWith("s1", { unread: false }, undefined);
});

it("rechecks the registered folder through the last delete admission", async () => {
  let projectId = "current";
  const queueError = new Error("Queue cleanup failed");
  const sessionDeleted = vi.fn(async () => {});
  const store = {
    db: {
      prepare: () => ({ get: async () => undefined }),
      outsideScope: (operation: () => Promise<void>) => operation(),
    },
    attachmentDir: "/attachments",
    assertAuthority: async () => {},
    sessionAuthority: async () => true,
    currentAuthorityGeneration: async () => 1,
    authenticated: async () => true,
    session: async () => ({ projectId, session: { blocks: [] } }),
    sameProject: async (a: string, b: string) => a === "current" && b === "alias",
    deleteSession: vi.fn(async () => {}),
  };
  const remove = (afterAdmission: string) =>
    handleSessionsRpc(
      {
        inHost: async () => true,
        invalidateSessionCopies: vi.fn(),
        sessionQueues: { delete: vi.fn().mockRejectedValue(queueError) },
        pullRequests: { sessionDeleted },
        handoffHistory: { retireSession: async () => {} },
        engine: {
          store,
          checkpoints: { retireDeletedSessionHistory: async () => ({}) },
          hasActiveRun: () => false,
          async withRetiredProviderWriterForDeletion(
            _id: string,
            commit: () => Promise<unknown>,
            admit: () => Promise<void>,
          ) {
            await admit();
            projectId = afterAdmission;
            return commit();
          },
        },
      } as never,
      {
        input: { method: "sessions.delete" },
        params: { sessionId: "s1", projectId: "alias" },
      } as never,
    );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(remove("current")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.any(String), queueError);
    expect(sessionDeleted).toHaveBeenCalledExactlyOnceWith("s1");
  } finally {
    warn.mockRestore();
  }
  await expect(remove("other")).rejects.toThrow("Session does not belong to this project");
  expect(store.deleteSession).toHaveBeenCalledOnce();
});

it("records an owner-linked pull request as a user link of the pull request service", async () => {
  const add = vi.fn(async () => ({ link: {}, created: true }));
  const changed = vi.fn();
  const updateSession = vi.fn(async () => ({ ok: true }));
  const dependencies = {
    engine: {
      store: {
        assertAuthority: async () => true,
        session: async () => ({ projectId: "p1" }),
      },
      updateSession,
    },
    pullRequests: { links: { add }, changed },
  };
  const update = (linkedWorkItem: unknown) =>
    handleSessionsRpc(
      dependencies as never,
      {
        input: { method: "sessions.update" },
        params: { sessionId: "s1", projectId: "p1", linkedWorkItem },
      } as never,
    );
  const ref = { host: "github.com", repo: "acme/app", number: 5 };
  await update({
    kind: "pr",
    repo: "acme/app",
    number: 5,
    url: "https://github.com/acme/app/pull/5",
  });
  expect(add).toHaveBeenCalledWith({ sessionId: "s1", projectId: "p1", ref, source: "user" });
  expect(changed).toHaveBeenCalledWith(ref, ["p1"], "mutation", ["links"]);
  add.mockClear();
  await update({
    kind: "issue",
    repo: "acme/app",
    number: 6,
    url: "https://github.com/acme/app/issues/6",
  });
  await update(null);
  expect(add).not.toHaveBeenCalled();
  // A failed link never undoes the session update.
  add.mockRejectedValueOnce(new Error("store busy"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await expect(
    update({ kind: "pr", repo: "acme/app", number: 5, url: "https://github.com/acme/app/pull/5" }),
  ).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
  expect(updateSession).toHaveBeenCalledTimes(4);
});

it("leaves an archive's pull request watches to the engine's one archive hook", async () => {
  const sessionArchived = vi.fn(async () => {});
  const updateSession = vi.fn(async () => ({ ok: true }));
  const dependencies = {
    engine: {
      store: {
        db: { prepare: () => ({ get: async () => undefined }) },
        assertAuthority: async () => true,
        session: async () => ({ projectId: "p1" }),
        pairedDevices: async () => ({ devices: [] }),
      },
      updateSession,
    },
    remoteActivity: { record: vi.fn() },
    pullRequests: { sessionArchived },
  };
  const update = (archived: boolean) =>
    handleSessionsRpc(
      dependencies as never,
      {
        input: { method: "sessions.update" },
        params: { sessionId: "s1", projectId: "p1", archived },
      } as never,
    );
  await update(false);
  await update(true);
  expect(updateSession).toHaveBeenLastCalledWith("s1", { archived: true }, undefined);
  // `engine.updateSession` runs `engine.sessionArchived`, shared by every archive path; the RPC
  // does not end the watches a second time.
  expect(sessionArchived).not.toHaveBeenCalled();
});
