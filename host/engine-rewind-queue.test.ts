import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { QUEUED_REWIND_REFUSAL } from "./sessions/rewind-queue";
import { GitSessionRewindService } from "./sessions/session-rewind";
import { durableWrite, refComponent } from "./git/turn-git-history";

vi.mock("./git/git-mutations", async (original) => ({
  ...(await original<typeof import("./git/git-mutations")>()),
  withHostGitMutation: (_cwd: string, work: () => Promise<unknown>) => work(),
}));

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** One message to rewind, and one subagent result that waits in the queue. */
async function rewindable() {
  const t = await setup();
  const value = await t.store.session(t.id);
  await t.store.save(
    {
      ...value,
      revision: value.revision + 1,
      session: { ...value.session, blocks: [{ id: "u1", role: "user", text: "Check the shop" }] },
    },
    { type: "test.seed" },
  );
  await t.queues.park(t.id, undefined, {
    id: "result",
    text: "Done",
    attachments: [],
    author: { kind: "delegation", runId: "r", title: "Child", reason: "completion" },
  });
  const rewind = (extra = {}) =>
    t.engine.rewind({
      type: "rewind",
      commandId: "rewind",
      sessionId: t.id,
      blockId: "u1",
      ...extra,
    });
  const parkMessage = () =>
    t.queues.park(t.id, undefined, { id: "mine", text: "Next", attachments: [] });
  const blockIds = async () =>
    (await t.store.session(t.id)).session.blocks.map((block) => block.id);
  return { ...t, rewind, parkMessage, blockIds };
}

/** Starts a managed rewind up to its rescue, which happens before any Git change. */
async function managedRewind() {
  const t = await rewindable();
  const adapter = t.engine.conversationRewindAdapter();
  await adapter.settle(t.id);
  const { revision } = await adapter.read(t.id);
  const rescueId = await adapter.rescue("managed", t.id, revision);
  const request = {
    operationId: "managed",
    sessionId: t.id,
    userBlockId: "u1",
    direction: "rewind" as const,
    expectedRevision: revision,
  };
  return { ...t, adapter, rescueId, request };
}

const held = { status: "paused", holdReason: "stopped" };

it("holds waiting results only when the rewind commits, and not again for its retry", async () => {
  const t = await rewindable();
  const before = await t.queues.get(t.id);
  await expect(t.rewind({ blockId: "missing" })).rejects.toThrow("cannot be rewound");
  await expect(t.rewind({ expectedRevision: 0 })).rejects.toThrow("conversation changed");
  vi.mocked(t.provider.stop).mockRejectedValueOnce(new Error("provider failed"));
  await expect(t.rewind()).rejects.toThrow("provider failed");
  const record = vi.spyOn(t.store, "recordReceipt").mockRejectedValueOnce(new Error("disk full"));
  await expect(t.rewind()).rejects.toThrow("disk full");
  record.mockRestore();
  expect(await t.queues.get(t.id)).toEqual(before);

  await t.rewind();
  expect(await t.queues.get(t.id)).toMatchObject({ messages: [{ id: "result" }], ...held });
  await t.queues.resumeReports(t.id, "message");
  await t.rewind();
  expect((await t.queues.get(t.id)).status).toBe("active");
});

it("rewinds nothing when another message is queued meanwhile", async () => {
  const t = await rewindable();
  vi.mocked(t.provider.stop).mockImplementationOnce(async () => {
    await t.parkMessage();
  });
  await expect(t.rewind()).rejects.toThrow("queue changed");
  expect(await t.blockIds()).toEqual(["u1"]);
  expect((await t.queues.get(t.id)).status).toBe("active");
});

/** Rewind and undo both settle the conversation in their gate before they touch Git. */
function settle(t: Awaited<ReturnType<typeof rewindable>>) {
  const adapter = t.engine.conversationRewindAdapter();
  return adapter.withSessionGate(t.id, () => adapter.settle(t.id));
}

it.each([
  ["only a result waits", false],
  ["a message waits too", true],
])("refuses a managed rewind while a turn runs and changes nothing: %s", async (_name, message) => {
  const t = await rewindable();
  t.engine.onParentStopped = vi.fn(async () => {});
  const { runId } = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  if (message) await t.parkMessage();
  const before = await t.queues.get(t.id);
  await expect(settle(t)).rejects.toThrow("Stop the current turn");
  expect(t.provider.cancel).not.toHaveBeenCalled();
  expect(t.provider.stop).not.toHaveBeenCalled();
  expect((await t.store.session(t.id)).status).toBe("running");
  expect(await t.queues.get(t.id)).toEqual(before);
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, runId);
  expect(t.engine.onParentStopped).not.toHaveBeenCalled();
});

it("refuses a managed rewind when a send was accepted just before it, and the turn goes on", async () => {
  const t = await rewindable();
  // The send is past its own check, but not saved yet.
  const record = t.store.recordReceipt.bind(t.store);
  let save = () => {};
  const saving = new Promise<void>((resolve) => (save = resolve));
  const spy = vi.spyOn(t.store, "recordReceipt").mockImplementationOnce(async (...args) => {
    await saving;
    return record(...args);
  });
  const send = t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  const refused = expect(settle(t)).rejects.toThrow("Stop the current turn");
  save();
  const { runId } = await send;
  await refused;
  await t.waitForTurnStart();
  expect(t.provider.cancel).not.toHaveBeenCalled();
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, runId);
});

it("refuses a managed rewind or undo of an idle chat while a message waits", async () => {
  const t = await rewindable();
  await t.parkMessage();
  const before = await t.queues.get(t.id);
  await expect(settle(t)).rejects.toThrow(QUEUED_REWIND_REFUSAL);
  expect(t.provider.stop).not.toHaveBeenCalled();
  expect(await t.queues.get(t.id)).toEqual(before);
});

it("refuses a managed rewind for a message queued while the idle provider stops", async () => {
  const t = await rewindable();
  const { revision } = await t.store.session(t.id);
  vi.mocked(t.provider.stop).mockImplementationOnce(async () => {
    await t.parkMessage();
  });
  await expect(settle(t)).rejects.toThrow(QUEUED_REWIND_REFUSAL);
  expect((await t.store.session(t.id)).revision).toBe(revision);
  expect(await t.queues.get(t.id)).toMatchObject({
    messages: [{ id: "result" }, { id: "mine" }],
    status: "active",
  });
});

it("starts no turn and loses no result between a managed rewind's check and its commit", async () => {
  const t = await rewindable();
  const send = (commandId: string) =>
    t.engine.command({ type: "send", commandId, sessionId: t.id, text: "Next" });
  const adapter = t.engine.conversationRewindAdapter();
  vi.mocked(t.provider.stop).mockImplementationOnce(async () => {
    await expect(send("during")).rejects.toThrow("A conversation change is in progress");
    await t.queues.park(t.id, undefined, {
      id: "late",
      text: "Done too",
      attachments: [],
      author: { kind: "delegation", runId: "r2", title: "Child", reason: "completion" },
    });
  });
  await adapter.withSessionGate(t.id, async () => {
    await adapter.settle(t.id);
    await expect(send("after")).rejects.toThrow("A conversation change is in progress");
    expect((await t.queues.get(t.id)).status).toBe("active");
    const { revision } = await adapter.read(t.id);
    await adapter.rescue("managed", t.id, revision);
    await adapter.restore({
      operationId: "managed",
      sessionId: t.id,
      userBlockId: "u1",
      direction: "rewind",
      expectedRevision: revision,
    });
  });
  expect(await t.queues.get(t.id)).toMatchObject({
    messages: [{ id: "result" }, { id: "late" }],
    ...held,
  });
  expect(t.turns).toHaveLength(0);
});

it("changes no queue, turn or message when the Git restore of a managed rewind fails", async () => {
  const t = await rewindable();
  t.engine.onParentStopped = vi.fn(async () => {});
  const { revision } = await t.store.session(t.id);
  const before = await t.queues.get(t.id);
  const root = join(t.directory, "rewind");
  const workspace = {
    id: "workspace",
    path: t.directory,
    revision: 1,
    owner: { kind: "session", id: t.id },
    branchRef: "refs/heads/fixture",
  };
  const plan = {
    token: "preview",
    expiresAt: 60_000,
    direction: "rewind",
    workspaceId: workspace.id,
    sessionId: t.id,
    userBlockId: "u1",
    expectedRevision: 1,
    expectedConversationRevision: revision,
    branchRef: workspace.branchRef,
    statusFingerprint: "fingerprint",
    blockers: [],
  };
  await durableWrite(
    join(root, "plans", `${refComponent(plan.token)}.json`),
    JSON.stringify({ plan, target: { head: "target", paths: [] } }),
  );
  const restore = vi.fn(() => Promise.reject(new Error("Git restore failed")));
  const service = new GitSessionRewindService({
    root,
    now: () => 1000,
    assertAuthority: (id: string, generation?: number) => t.store.assertAuthority(id, generation),
    conversation: t.engine.conversationRewindAdapter(),
    registry: {
      findOperation: async () => null,
      listOperations: async () => [],
      saveOperation: async () => {},
    },
    history: {
      workspace: async () => workspace,
      capture: async () => ({ head: "current", paths: [] }),
      retain: async () => {},
      fingerprint: async () => "fingerprint",
      snapshotFingerprint: () => "fingerprint",
      restore,
    },
    activity: { reserve: async () => ({ id: "reservation" }), release: async () => {} },
  } as never);
  await expect(
    service.apply({
      workspaceId: workspace.id,
      sessionId: t.id,
      expectedRevision: 1,
      expectedConversationRevision: revision,
      planToken: plan.token,
      idempotencyKey: "key",
    }),
  ).rejects.toThrow("Git restore failed");
  expect(restore).toHaveBeenCalledOnce();
  expect(await t.queues.get(t.id)).toEqual(before);
  expect((await t.store.session(t.id)).revision).toBe(revision);
  expect(t.provider.cancel).not.toHaveBeenCalled();
  expect(t.engine.onParentStopped).not.toHaveBeenCalled();
});

it("holds waiting results for a managed rewind and its undo, once each", async () => {
  const t = await managedRewind();
  expect((await t.queues.get(t.id)).status).toBe("active");
  const receipt = await t.adapter.restore(t.request);
  expect(await t.queues.get(t.id)).toMatchObject({ messages: [{ id: "result" }], ...held });
  await t.queues.resumeReports(t.id, "message");
  expect(await t.adapter.restore(t.request)).toEqual(receipt);
  expect((await t.queues.get(t.id)).status).toBe("active");

  const undo = {
    ...t.request,
    operationId: "undo",
    direction: "undo" as const,
    transcriptRescueId: t.rescueId,
    expectedRevision: receipt.revision,
  };
  await t.adapter.restore(undo);
  expect(await t.blockIds()).toEqual(["u1"]);
  expect(await t.queues.get(t.id)).toMatchObject(held);
});

it("holds a message queued after a managed rewind was prepared, instead of refusing", async () => {
  const t = await managedRewind();
  await t.parkMessage();
  await t.adapter.restore(t.request);
  expect(await t.blockIds()).toEqual([]);
  expect(await t.queues.get(t.id)).toMatchObject({
    messages: [{ id: "result" }, { id: "mine" }],
    ...held,
  });
});

it("holds nothing when the managed receipt cannot be written", async () => {
  const t = await managedRewind();
  await t.adapter.receipt("managed");
  const before = await t.queues.get(t.id);
  const prepare = t.store.db.prepare.bind(t.store.db);
  const spy = vi.spyOn(t.store.db, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    if (sql.startsWith("INSERT INTO managed_rewind_receipts"))
      statement.run = async () => {
        throw new Error("receipt disk failure");
      };
    return statement;
  });
  await expect(t.adapter.restore(t.request)).rejects.toThrow("receipt disk failure");
  spy.mockRestore();
  expect(await t.queues.get(t.id)).toEqual(before);
  expect(await t.blockIds()).toEqual(["u1"]);
});

it("clears memoized receipt schema initialization after a transient CREATE failure", async () => {
  const t = await managedRewind();
  const exec = t.store.db.exec.bind(t.store.db);
  let createCalls = 0;
  let releaseFailure!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFailure = resolve;
  });
  const spy = vi.spyOn(t.store.db, "exec").mockImplementation(async (sql) => {
    if (sql.includes("CREATE TABLE IF NOT EXISTS managed_rewind_receipts")) {
      createCalls += 1;
      if (createCalls === 1) {
        await gate;
        throw new Error("transient schema failure");
      }
    }
    return exec(sql);
  });

  const first = t.adapter.receipt("op-1");
  const second = t.adapter.receipt("op-2");
  releaseFailure();
  const [r1, r2] = await Promise.allSettled([first, second]);
  expect(r1.status).toBe("rejected");
  expect(r2.status).toBe("rejected");
  expect(r1.status === "rejected" && r1.reason).toBe(r2.status === "rejected" ? r2.reason : null);
  expect(createCalls).toBe(1);

  expect(await t.adapter.receipt("op-1")).toBeNull();
  expect(createCalls).toBe(2);
  const restored = await t.adapter.restore(t.request);
  expect(await t.adapter.receipt(t.request.operationId)).toEqual(restored);
  expect(createCalls).toBe(2);
  spy.mockRestore();
});

/** A chat on the default account, whose provider forgets the conversation when it stops. */
async function boundChat() {
  const t = await rewindable();
  const bound = new Map<string, string>();
  const sentWith: (string | undefined)[] = [];
  vi.mocked(t.provider.bind).mockImplementation((id, providerId) => void bound.set(id, providerId));
  const { stop, send } = t.provider;
  t.provider.stop = vi.fn(async (id) => {
    bound.delete(id);
    return stop(id);
  }) as typeof stop;
  t.provider.send = vi.fn((input) => {
    sentWith.push(bound.get(input.sessionId));
    return send(input);
  }) as typeof send;
  const value = await t.store.session(t.id);
  await t.store.save(
    {
      ...value,
      revision: value.revision + 1,
      session: { ...value.session, providerSessionId: "conversation" },
    },
    { type: "test.seed" },
  );
  bound.set(t.id, "conversation");
  const next = async () => {
    await t.queues.change(t.id, await t.queues.get(t.id), { messages: [] });
    await t.engine.command({ type: "send", commandId: "next", sessionId: t.id, text: "Next" });
    await t.waitForTurnStart();
    t.turns[0].finish();
    return sentWith;
  };
  const clear = () =>
    t.engine.clearConversation({
      type: "send",
      commandId: "clear",
      sessionId: t.id,
      text: "/clear",
    });
  return { ...t, next, clear };
}
type BoundChat = Awaited<ReturnType<typeof boundChat>>;

it.each<[string, (t: BoundChat) => Promise<unknown>]>([
  [
    "a rewind",
    async (t) => {
      vi.mocked(t.provider.stop).mockImplementationOnce(async (id) => {
        t.provider.bind(id, "", "");
        await t.parkMessage();
      });
      await expect(t.rewind()).rejects.toThrow("queue changed");
    },
  ],
  [
    "a managed rewind",
    async (t) => {
      vi.mocked(t.provider.stop).mockImplementationOnce(async (id) => {
        t.provider.bind(id, "", "");
        await t.parkMessage();
      });
      await expect(settle(t)).rejects.toThrow(QUEUED_REWIND_REFUSAL);
    },
  ],
  [
    "a clear",
    async (t) => {
      vi.mocked(t.provider.stop).mockImplementationOnce(async (id) => {
        t.provider.bind(id, "", "");
        await t.store.db.scope(async () => {
          const value = await t.store.session(id);
          await t.store.save({ ...value, revision: value.revision + 1 }, { type: "test.change" });
        });
      });
      await t.queues.change(t.id, await t.queues.get(t.id), { messages: [] });
      await expect(t.clear()).rejects.toThrow("changed while clearing");
    },
  ],
])(
  "continues the same conversation on the default account after %s was refused",
  async (_n, refuse) => {
    const t = await boundChat();
    await refuse(t);
    expect(await t.next()).toEqual(["conversation"]);
  },
);

it.each<[string, (t: BoundChat) => Promise<unknown>]>([
  ["a rewind", (t) => t.rewind()],
  [
    "a clear",
    async (t) => {
      await t.queues.change(t.id, await t.queues.get(t.id), { messages: [] });
      await t.clear();
    },
  ],
])("starts a new conversation after %s went through", async (_name, change) => {
  const t = await boundChat();
  await change(t);
  expect((await t.store.session(t.id)).session.providerSessionId).toBeUndefined();
  expect(await t.next()).toEqual([undefined]);
});

it("runs onParentStopped outside the settling owner database scope", async () => {
  const t = await setup();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let allowRead!: () => void;
  const gate = new Promise<void>((resolve) => {
    allowRead = resolve;
  });
  let stoppedDone!: () => void;
  const done = new Promise<void>((resolve) => {
    stoppedDone = resolve;
  });
  let observedRunId: string | undefined;
  t.engine.onParentStopped = async (sessionId) => {
    await gate;
    observedRunId = await t.store.sessionRunId(sessionId);
    stoppedDone();
  };
  try {
    const { runId } = await t.engine.command({
      type: "send",
      commandId: "stop-scope-send",
      sessionId: t.id,
      text: "run",
    });
    await t.waitForTurnStart();
    await t.engine.command({
      type: "cancel",
      commandId: "stop-scope-cancel",
      sessionId: t.id,
      runId,
    });
    await t.engine.waitForRun(t.id, runId);
    allowRead();
    await done;
    expect(observedRunId).toBe(runId);
    expect(warn).not.toHaveBeenCalledWith("Subagent stop failed:", expect.anything());
  } finally {
    warn.mockRestore();
  }
});

it("skips outside-workspace edit paths during checkpoint attribution while keeping workspace paths", async () => {
  const t = await setup();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const prepareSpy = vi.spyOn(t.engine.checkpoints, "prepareFilesTurn").mockResolvedValue();
  const claimSpy = vi.spyOn(t.engine.checkpoints, "claim").mockResolvedValue();
  const outsidePath = join(t.project.cwd, "..", "outside-plan.md");
  const insidePath = join(t.project.cwd, "inside.txt");
  try {
    const { runId } = await t.engine.command({
      type: "send",
      commandId: "checkpoint-paths-send",
      sessionId: t.id,
      text: "edit files",
    });
    await t.waitForTurnStart();
    t.turns[0].input.onEvent({
      type: "tool.started",
      callId: "c1",
      title: "Edit",
      kind: "edit",
      paths: [outsidePath, ".git/HEAD", insidePath],
    });
    t.turns[0].input.onEvent({
      type: "tool.updated",
      callId: "c1",
      title: "Edit",
      kind: "edit",
      status: "completed",
      paths: [outsidePath, ".git/HEAD", insidePath],
    });
    t.turns[0].input.onEvent({
      type: "tool.updated",
      callId: "c2",
      title: "Write",
      kind: "edit",
      status: "completed",
      paths: [outsidePath],
    });
    await vi.waitFor(() => {
      expect(prepareSpy).toHaveBeenCalledWith(t.id, t.project.cwd, runId, ["inside.txt"]);
      expect(claimSpy).toHaveBeenCalledWith(t.id, t.project.cwd, runId, ["inside.txt"]);
    });
    expect(claimSpy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalledWith("Checkpoint tool attribution failed", expect.anything());
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, runId);
  } finally {
    prepareSpy.mockRestore();
    claimSpy.mockRestore();
    warn.mockRestore();
  }
});
