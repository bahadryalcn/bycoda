import { afterEach, expect, it } from "vitest";
import { EngineOperations } from "./engine-operations";
import { cleanups, setup } from "./engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("waits for a busy session outside the global database writer", async () => {
  const { engine, store, id } = await setup("codex");
  const operations = (engine as unknown as { operations: EngineOperations }).operations;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const holding = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const predecessor = operations.run(id, async () => {
    entered();
    await held;
  });
  await holding;
  const command = engine.command({
    type: "configure",
    commandId: "configure-behind-busy-session",
    sessionId: id,
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
  });
  // Let the command reach its same-session wait before an unrelated writer queues.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const unrelated = store.db.scope(async () => "written");
  const outcome = await Promise.race([
    unrelated,
    new Promise((resolve) => setTimeout(resolve, 1_000, "blocked")),
  ]);
  release();
  await predecessor;
  expect(outcome).toBe("written");
  expect((await command).sessionId).toBe(id);
  // Same-session order still holds: the command applied after its predecessor.
  expect((await store.session(id)).session.runtimeMode).toBe("supervised");
});

it.each(["updateSession", "sessionStoreWrite"] as const)(
  "%s waits for a provider retirement without holding the database writer",
  async (method) => {
    const { engine, store, id } = await setup("codex");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const holding = new Promise<void>((resolve) => {
      entered = resolve;
    });
    // Retirement holds the session key outside the writer until its gate opens.
    const retirement = engine.withRetiredProviderWriter(
      id,
      async () => "retired",
      async () => {
        entered();
        await gate;
      },
    );
    await holding;
    const write =
      method === "updateSession"
        ? engine.updateSession(id, { title: "Renamed behind retirement" })
        : engine.sessionStoreWrite(id, () =>
            store.updateSession(id, { title: "Renamed behind retirement" }),
          );
    let settled = false;
    void write.then(
      () => (settled = true),
      () => (settled = true),
    );
    // Let the write reach its same-session wait before an unrelated writer queues.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const unrelated = store.db.scope(async () => "written");
    const outcome = await Promise.race([
      unrelated,
      new Promise((resolve) => setTimeout(resolve, 1_000, "blocked")),
    ]);
    expect(settled).toBe(false);
    release();
    expect(outcome).toBe("written");
    expect(await retirement).toBe("retired");
    await write;
    expect((await store.session(id)).session.title).toBe("Renamed behind retirement");
  },
);

it("refuses work that owns the writer instead of waiting for ever for a busy conversation", async () => {
  const operations = new EngineOperations(() => true, 20);
  let release!: () => void;
  const holder = operations.run("a", () => new Promise<void>((resolve) => (release = resolve)));
  const nested = <R>(work: () => R | Promise<R>) => Promise.resolve().then(work);
  await expect(operations.admit("a", nested, () => "written")).rejects.toMatchObject({
    code: "COMMAND_BUSY",
    retryable: true,
  });
  release();
  await holder;
  await expect(operations.admit("a", nested, () => "written")).resolves.toBe("written");
});

it("keeps the writer free and the call order while queued work waits for a busy key", async () => {
  const operations = new EngineOperations();
  // A one-owner writer like the store's scope, without reentrancy.
  let writer = Promise.resolve();
  const scope = <R>(work: () => R | Promise<R>): Promise<R> => {
    const result = writer.then(work);
    writer = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A session operation that runs outside the writer, like a provider retirement.
  const busy = operations.run("a", () => held);
  const seen: string[] = [];
  const first = operations.admit("a", scope, () => void seen.push("first"), true);
  const rejected = operations.admit(
    "a",
    () => Promise.reject(new Error("Writer refused admission")),
    () => void seen.push("rejected"),
    true,
  );
  const second = operations.admit("a", scope, () => void seen.push("second"), true);
  const unrelated = scope(() => "written");
  try {
    await expect(rejected).rejects.toThrow("Writer refused admission");
    const outcome = await Promise.race([
      unrelated,
      new Promise((resolve) => setTimeout(resolve, 1_000, "blocked")),
    ]);
    expect(outcome).toBe("written");
    expect(seen).toEqual([]);
    release();
    const drained = await operations.drain().then(() => [...seen]);
    expect(drained).toEqual(["first", "second"]);
  } finally {
    release();
    await Promise.all([busy, first, second]);
  }
});

it("keeps consecutive event writes ahead of a later database read", async () => {
  const { store } = await setup();
  const operations = new EngineOperations();
  const scope = <T>(work: () => T | Promise<T>) => store.db.scope(work);
  const seen: string[] = [];
  const first = operations.admit("a", scope, () => void seen.push("event"), true);
  const second = operations.admit("a", scope, () => void seen.push("settlement"), true);
  const read = scope(() => [...seen]);
  await Promise.all([read, first, second]);
  expect(await read).toEqual(["event", "settlement"]);
});

it("persists a provider's final output after a busy session releases without blocking the writer", async () => {
  const { engine, store, turns, id, waitForTurnStart } = await setup();
  const accepted = await engine.command({
    type: "send",
    commandId: "send-before-busy-session",
    sessionId: id,
    text: "Work",
  });
  await waitForTurnStart();

  const operations = (engine as unknown as { operations: EngineOperations }).operations;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const busy = operations.run(id, () => held);
  turns[0].input.onEvent({ type: "message.delta", text: "Final provider output" });
  turns[0].finish();

  try {
    await expect(
      Promise.race([
        store.db.scope(() => "written"),
        new Promise((resolve) => setTimeout(resolve, 1_000, "blocked")),
      ]),
    ).resolves.toBe("written");
  } finally {
    release();
  }
  await busy;
  await engine.waitForRun(id, accepted.runId);
  const settled = await store.session(id);
  expect(settled.status).toBe("idle");
  expect(settled.session.blocks).toContainEqual(
    expect.objectContaining({ role: "assistant", text: "Final provider output" }),
  );
});

it("reports whether a key would run now, including a reentrant owner", async () => {
  const operations = new EngineOperations();
  expect(operations.idle("a")).toBe(true);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = operations.run("a", async () => {
    expect(operations.idle("a")).toBe(true);
    await held;
  });
  expect(operations.idle("a")).toBe(false);
  expect(operations.idle("b")).toBe(true);
  release();
  await running;
  await operations.drain("a");
  expect(operations.idle("a")).toBe(true);
});

it("orders accepted events and settlement while an unrelated session progresses", async () => {
  const operations = new EngineOperations();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: string[] = [];
  const event = operations.enqueue("a", async () => {
    seen.push("event-start");
    await held;
    seen.push("event-committed");
  });
  const settled = operations.enqueue("a", () => {
    seen.push("settled");
  });
  await operations.run("b", () => {
    seen.push("other-session");
  });
  expect(seen).toEqual(["event-start", "other-session"]);
  release();
  await Promise.all([event, settled]);
  expect(seen).toEqual(["event-start", "other-session", "event-committed", "settled"]);
});

it("allows awaited nested operations and retires inherited owners before later callbacks", async () => {
  const operations = new EngineOperations();
  let later!: () => Promise<string>;
  await operations.run("a", async () => {
    expect(await operations.run("a", () => "nested")).toBe("nested");
    later = () => operations.run("a", () => "later");
  });
  expect(await later()).toBe("later");
  await expect(
    operations.run("a", () => {
      throw new Error("failed");
    }),
  ).rejects.toThrow("failed");
  expect(await operations.run("a", () => "after failure")).toBe("after failure");
  await operations.drain();
});

it("validates managed workspace outside the global database writer during updateSession", async () => {
  const { engine, store, id } = await setup("codex");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  engine.setManagedTurnHistoryAdapter({
    workspaceForSession: async () => {
      entered.resolve();
      await release.promise;
      return null;
    },
    assertWritable: async () => {},
    history: {
      list: async () => [],
      begin: async () => ({}) as never,
      end: async () => ({}) as never,
    },
    activity: {
      start: async () => ({ id: "a" }) as never,
      stop: async () => {},
    },
    exactGitRewindEnabled: async () => false,
  } as never);

  const update = engine.updateSession(id, { title: "Updated without holding writer" });
  await entered.promise;
  try {
    const outcome = await Promise.race([
      store.db.scope(() => "written"),
      new Promise((resolve) => setTimeout(resolve, 500, "blocked")),
    ]);
    expect(outcome).toBe("written");
  } finally {
    release.resolve();
  }
  const summary = await update;
  expect(summary.title).toBe("Updated without holding writer");
});
