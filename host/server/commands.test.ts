import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { QueueDrainer, queueRowCommands } from "../sessions/queue-drainer";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { previewBlock } from "../sessions/transcriptPage";
import { subagentRelayPrompt } from "../../src/features/sessions/model/subagentRelay";
import {
  BACKGROUND_OWNER_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
  DELEGATION_PARENT_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import { createCommandsRuntime } from "./commands";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("sends while other work of the conversation still has to write, without stopping the Host", async () => {
  const t = await setup();
  const { commandService } = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const holding = new Promise<void>((resolve) => (entered = resolve));
  // Like a rename or a new title: it has the conversation first and the database only later.
  const other = t.engine.withRetiredProviderWriter(
    t.id,
    () => t.store.db.scope(async () => "written"),
    async () => {
      entered();
      await gate;
    },
  );
  await holding;
  const sent = commandService.dispatch(
    { type: "send", commandId: "behind-other-work", sessionId: t.id, text: "Go on" },
    { authorized: async () => true, principalId: "owner" },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  const late = new Promise((resolve) => setTimeout(resolve, 3_000, "blocked"));
  expect(await Promise.race([other, late])).toBe("written");
  expect(await Promise.race([sent, late])).toMatchObject({ sessionId: t.id });
  await t.waitForTurnStart();
  t.turns[0].finish();
});

it("lets only a steer sent through the command service run next from the queue", async () => {
  const t = await setup();
  t.provider.steer = vi.fn(async () => {});
  t.provider.steerReady = () => false;
  const runtime = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  const started = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  t.turns[0].input.onAccepted?.();
  const steer = (commandId: string) => ({
    type: "steer" as const,
    commandId,
    sessionId: t.id,
    runId: started.runId!,
    text: commandId,
  });
  await runtime.commandService.dispatch(steer("from-client"), {
    authorized: async () => true,
    principalId: "owner",
  });
  // Delegation, the assistant and Work call the engine directly.
  await t.engine.command(steer("from-delegation"));
  expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual([
    "from-client",
    "from-delegation",
  ]);
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, started.runId);
  // The client's steer runs next from the queue; the other one is gone for good.
  expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual(["from-client"]);
  expect(t.provider.steer).not.toHaveBeenCalled();
});

it("accepts a steer while the Host is writing the one before it, and delivers both in order", async () => {
  const t = await setup();
  const releases: Array<() => void> = [];
  const steered: string[] = [];
  t.provider.steerReady = () => true;
  t.provider.steer = vi.fn(async (input) => {
    steered.push(input.text);
    await new Promise<void>((resolve) => releases.push(resolve));
  });
  const runtime = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  const started = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  t.turns[0].input.onAccepted?.();
  const steer = (commandId: string) =>
    runtime.commandService.dispatch(
      { type: "steer", commandId, sessionId: t.id, runId: started.runId!, text: commandId },
      { authorized: async () => true, principalId: "owner" },
    );
  await steer("one");
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  // The Host holds the queue claim while it writes a steer. That must not turn the next one away.
  expect((await t.queues.get(t.id)).claim?.id).toBe("one");
  await expect(steer("two")).resolves.toMatchObject({ commandId: "two" });
  releases[0]();
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  releases[1]();
  await vi.waitFor(async () => expect((await t.queues.get(t.id)).messages).toEqual([]));
  expect(steered.map((text) => ["one", "two"].find((name) => text.includes(name)))).toEqual([
    "one",
    "two",
  ]);
  // A delivered steer is a short message that was sent whole: nothing is left to load.
  const { session } = await t.store.session(t.id);
  for (const id of ["one", "two"]) {
    const block = session.blocks.find((entry) => entry.id === id)!;
    expect(block).toBeDefined();
    expect(previewBlock(block, 1).remoteContent).toBeUndefined();
  }
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, started.runId);
});

it("refuses to send a waiting subagent message by hand once its subagent is out of reach", async () => {
  const t = await setup();
  const change = async (session: Record<string, unknown>) => {
    const current = await t.store.session(t.id);
    await t.store.save(
      {
        ...current,
        revision: current.revision + 1,
        session: { ...current.session, ...session },
      },
      { type: "test" },
    );
  };
  const address = { harness: "codex" as const, providerSessionId: "thread-1", id: "child-1" };
  await change({
    providerSessionId: "thread-1",
    blocks: [
      {
        id: "agent-row",
        role: "tool",
        text: "Review",
        tool: { callId: "spawn", kind: "agent", status: "completed" },
        agentRun: { name: "Reviewer", steps: [], address },
      },
    ],
  });
  const text = "Pass this on to the reviewer.";
  await t.queues.park(t.id, undefined, {
    id: "row",
    text,
    attachments: [],
    author: {
      kind: "subagent",
      name: "Reviewer",
      blockId: "agent-row",
      address,
      reason: "message",
    },
  });
  // The main agent that started the subagent is gone.
  await change({ providerSessionId: "thread-2" });
  const runtime = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  const { revision } = await t.queues.get(t.id);
  await expect(
    runtime.commandService.dispatch(
      {
        type: "send",
        commandId: "by-hand",
        sessionId: t.id,
        text,
        queued: { id: "row", clientId: "mobile:a", revision },
      },
      { authorized: async () => true, principalId: "owner" },
    ),
  ).rejects.toThrow("earlier provider session");
  expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual(["row"]);
  expect(t.turns).toHaveLength(0);
  expect(await t.store.receiptStatus("by-hand")).toBeFalsy();
  // Steering the row into a running turn needs the same subagent.
  const { runId } = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  const current = await t.queues.get(t.id);
  await expect(
    runtime.commandService.dispatch(
      {
        type: "steer",
        commandId: "steer-by-hand",
        sessionId: t.id,
        runId,
        text,
        queued: { id: "row", clientId: "mobile:a", revision: current.revision },
      },
      { authorized: async () => true, principalId: "owner" },
    ),
  ).rejects.toThrow("earlier provider session");
  expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined();
  expect(await t.store.receiptStatus("steer-by-hand")).toBeFalsy();
  t.turns[0].finish();
});

/** A paired device, with the real service, engine, queue and drainer. One result waits, paused. */
async function withPausedResult(reason: string) {
  const t = await setup();
  // Held before the drainer exists, so nothing is sent before the test says so.
  await t.queues.park(t.id, undefined, {
    id: "result",
    text: "The totals are right",
    attachments: [],
    author: { kind: "delegation", runId: "r", title: "Child", reason: "completion" },
  });
  await t.queues.hold(t.id, reason);
  const drainer = new QueueDrainer(t.queues, {
    outsideScope: (action) => t.store.db.outsideScope(action),
    ready: async (id) =>
      (await t.store.session(id)).status !== "running" && !(await t.engine.busyReason(id)),
    send: async (id, row) => {
      const commands = queueRowCommands(id, row, (await t.store.session(id)).session);
      await t.engine.withMessageAuthor(row.author!, async () => {
        for (const command of commands) await t.engine.command(command);
      });
    },
    transaction: async (action) => await t.store.transaction(action, "critical"),
  });
  cleanups.push(() => drainer.close());
  await drainer.ready;
  t.engine.onSettled = (id, outcome) => drainer.settled(id, outcome);
  t.engine.onUnblocked = () => drainer.kickWaiting();
  const { commandService } = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: drainer,
    crews: { ownerDirective: async () => {} },
  } as never);
  const principalId = createHash("sha256")
    .update((await t.store.issueDevice("Desktop", "desktop")).token)
    .digest("hex");
  await drainer.idle();
  return {
    ...t,
    drainer,
    dispatch: (command: unknown) =>
      commandService.dispatch(command, { authorized: async () => true, principalId }),
    message: (commandId: string, extra: object = {}) => ({
      type: "send",
      commandId,
      sessionId: t.id,
      text: commandId,
      ...extra,
    }),
  };
}

it.each([
  ["background work", { modelSettings: { [BACKGROUND_OWNER_KEY]: "task" } }, {}, undefined],
  ["a parent chat", { modelSettings: { [DELEGATION_PARENT_KEY]: "{}" } }, {}, undefined],
  ["a Crew member", { modelSettings: { [CREW_MEMBER_KEY]: "on" } }, {}, undefined],
  ["a Crew coordinator", { modelSettings: { [CREW_TOOLS_KEY]: "on" } }, {}, undefined],
  ["the assistant", {}, { managedBy: { assistant: true } }, undefined],
  ["a task", {}, {}, ["tasks", (id: string) => ({ sessionId: id })]],
  ["a task's reviewer", {}, {}, ["tasks", (id: string) => ({ reviewer: { sessionId: id } })]],
  ["an epic's planner", {}, {}, ["goals", (id: string) => ({ plannerSessionId: id })]],
  ["a final reviewer", {}, {}, ["goals", (id: string) => ({ finalAcceptance: { sessionId: id } })]],
] as const)(
  "refuses Room and app requests, but not the owner, in a chat of %s",
  async (_name, session, patch, work) => {
    const t = await setup();
    const value = await t.store.session(t.id);
    await t.store.save(
      {
        ...value,
        ...patch,
        revision: value.revision + 1,
        session: { ...value.session, ...session },
      } as typeof value,
      { type: "test" },
    );
    if (work) {
      const [table, row] = work;
      await t.store.db.exec(
        `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      );
      await t.store.db
        .prepare(`INSERT INTO ${table}(id,value) VALUES('work',?)`)
        .run(JSON.stringify(row(t.id)));
    }
    const { commandService } = createCommandsRuntime({
      engine: t.engine,
      readSessionView: (id: string) => t.store.session(id),
      featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
      touchSessionWorkspace: async () => {},
      questionBinding: async () => undefined,
      attachmentOwnership: {},
      sessionQueues: t.queues,
      queueDrainer: { kick: () => {} },
      crews: { ownerDirective: async () => {} },
    } as never);
    const device = createHash("sha256")
      .update((await t.store.issueDevice("Desktop", "desktop")).token)
      .digest("hex");
    const dispatch = (commandId: string, type: "send" | "draft", principalId: string, extra = {}) =>
      commandService.dispatch(
        { type, commandId, sessionId: t.id, text: "Check the shop", ...extra },
        { authorized: async () => true, principalId },
      );
    for (const type of ["send", "draft"] as const) {
      await expect(
        dispatch(`app-${type}`, type, device, { appRequest: true }),
      ).rejects.toMatchObject({ code: "COMMAND_INVALID" });
      await expect(dispatch(`agent-${type}`, type, "management:chat")).rejects.toMatchObject({
        code: "COMMAND_INVALID",
      });
      for (const id of [`app-${type}`, `agent-${type}`])
        expect(await t.store.receiptStatus(id)).toBeFalsy();
    }
    // A chat holds one draft at a time.
    const discard = (draftBlockId: string) =>
      t.engine.command({
        type: "removeDraft",
        commandId: `discard-${draftBlockId}`,
        sessionId: t.id,
        draftBlockId,
      });
    await expect(dispatch("owner-draft", "draft", device)).resolves.toMatchObject({
      commandId: "owner-draft",
    });
    await discard("owner-draft");
    // The Crew service, and work that calls the engine directly, keep their own rules.
    await expect(dispatch("crew-draft", "draft", "crew:run")).resolves.toMatchObject({
      commandId: "crew-draft",
    });
    await discard("crew-draft");
    await expect(
      t.engine.command({ type: "draft", commandId: "direct", sessionId: t.id, text: "Check" }),
    ).resolves.toMatchObject({ commandId: "direct" });
    if (work?.[0] !== "tasks") return;
    await expect(dispatch("owner-send", "send", device)).resolves.toMatchObject({
      commandId: "owner-send",
    });
    await t.waitForTurnStart();
    t.turns[0].finish();
  },
);

it("takes the owner's send and draft in a running Crew's coordinator chat, but no member's", async () => {
  const t = await setup();
  await t.store.db.exec(
    "CREATE TABLE IF NOT EXISTS crew_runs_v2 (run_id TEXT, coordinator_session_id TEXT, status TEXT)",
  );
  await t.store.db.exec(
    "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  await t.store.db
    .prepare(
      "INSERT INTO crew_runs_v2(run_id,coordinator_session_id,status) VALUES('run',?,'running')",
    )
    .run(t.id);
  const { commandService } = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  const device = createHash("sha256")
    .update((await t.store.issueDevice("Desktop", "desktop")).token)
    .digest("hex");
  const dispatch = (commandId: string, type: "send" | "draft", extra = {}) =>
    commandService.dispatch(
      { type, commandId, sessionId: t.id, text: "Check the shop", ...extra },
      { authorized: async () => true, principalId: device },
    );
  for (const type of ["draft", "send"] as const)
    await expect(dispatch(`room-${type}`, type, { appRequest: true })).rejects.toMatchObject({
      code: "COMMAND_INVALID",
    });
  await expect(dispatch("mine-draft", "draft")).resolves.toMatchObject({ commandId: "mine-draft" });
  await expect(dispatch("mine", "send")).resolves.toMatchObject({ commandId: "mine" });
  await t.waitForTurnStart();
  t.turns[0].finish();
  // The same chat as a member: only the Crew service writes there.
  await t.store.db.prepare("UPDATE crew_runs_v2 SET coordinator_session_id='lead'").run();
  await t.store.db
    .prepare("INSERT INTO tasks(id,value) VALUES('work',?)")
    .run(JSON.stringify({ crewRunId: "run", sessionId: t.id }));
  for (const type of ["draft", "send"] as const)
    await expect(dispatch(`member-${type}`, type)).rejects.toMatchObject({
      code: "COMMAND_INVALID",
    });
});

it("lets a stopped result go on after the owner's next message, once", async () => {
  const t = await withPausedResult("stopped");
  expect(t.turns).toHaveLength(0);
  const { runId } = await t.dispatch(t.message("mine"));
  await t.waitForTurnStart();
  expect((await t.queues.get(t.id)).status).toBe("active");
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, runId);
  await t.waitForTurnStart(2);
  expect(t.turns[1].input.text).toContain("The totals are right");
  expect((await t.queues.get(t.id)).messages).toEqual([]);
  t.turns[1].finish();
});

it.each([["automatic"], ["agentText"]])(
  "keeps the owner's pause after a message marked %s",
  async (mark) => {
    const t = await withPausedResult("stopped");
    const { runId } = await t.dispatch(t.message("marked", { [mark]: true }));
    await t.waitForTurnStart();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, runId);
    await t.drainer.idle();
    expect(t.turns).toHaveLength(1);
    expect(await t.queues.get(t.id)).toMatchObject({
      messages: [{ id: "result" }],
      status: "paused",
      holdReason: "stopped",
    });
  },
);

it("holds a result for a Stop that arrives after its turn ended well, and only once", async () => {
  const t = await withPausedResult("Provider crashed");
  // The good end already released the hold, but the result has not gone out yet.
  const { runId } = await t.engine.command(t.message("mine"));
  await t.waitForTurnStart();
  vi.spyOn(t.drainer, "kick").mockImplementation(() => {});
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, runId);
  await vi.waitFor(async () => expect((await t.queues.get(t.id)).status).toBe("active"));
  const stop = { type: "cancel", commandId: "stop", sessionId: t.id, runId };
  await t.dispatch(stop);
  expect(await t.queues.get(t.id)).toMatchObject({ status: "paused", holdReason: "stopped" });
  expect(t.turns).toHaveLength(1);
  // The owner writes again. The repeated Stop must not hold the result a second time.
  await t.queues.resumeReports(t.id, "message");
  await t.dispatch(stop);
  expect((await t.queues.get(t.id)).status).toBe("active");
});

it.each([
  ["unchanged by the owner's device", "device", "Check the shop", true],
  ["unchanged except for spaces", "device", " Check the shop\n", true],
  ["changed by the owner's device", "device", "Check the shop and the cart", false],
  ["changed by another caller", "management:other", "Check the shop and the cart", true],
] as const)(
  "decides who wrote an agent's draft, also after a lost reply: %s",
  async (_name, caller, text, agents) => {
    const t = await setup();
    const value = await t.store.session(t.id);
    await t.store.save(
      {
        ...value,
        revision: value.revision + 1,
        session: {
          ...value.session,
          blocks: [
            {
              id: "draft",
              role: "user",
              text: "Check the shop",
              draft: true,
              author: { kind: "delegation", runId: "r", title: "Child", reason: "message" },
            },
          ],
        },
      },
      { type: "test.seed" },
    );
    const ownerDirective = vi.fn(async () => {});
    const { commandService } = createCommandsRuntime({
      engine: t.engine,
      readSessionView: (id: string) => t.store.session(id),
      featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
      touchSessionWorkspace: async () => {},
      questionBinding: async () => undefined,
      attachmentOwnership: {},
      sessionQueues: t.queues,
      queueDrainer: { kick: () => {} },
      crews: { ownerDirective },
    } as never);
    const device = createHash("sha256")
      .update((await t.store.issueDevice("Desktop", "desktop")).token)
      .digest("hex");
    const command = vi.spyOn(t.engine, "command");
    const send = () =>
      commandService.dispatch(
        { type: "send", commandId: "sent", sessionId: t.id, text, draftBlockId: "draft" },
        { authorized: async () => true, principalId: caller === "device" ? device : caller },
      );
    const receipt = await send();
    expect(command.mock.calls[0][2]).toEqual({
      ownerClient: true,
      ...(agents ? { agentText: true } : {}),
    });
    await t.waitForTurnStart();
    // The app sends the same command again. The draft is gone, and nothing may act twice.
    expect(await send()).toEqual(receipt);
    expect(t.turns).toHaveLength(1);
    expect(ownerDirective).toHaveBeenCalledTimes(agents ? 0 : 1);
    t.turns[0].finish();
  },
);

it("refuses an older phone's Retry that repeats a subagent request as the owner's text", async () => {
  const t = await setup();
  const author = {
    kind: "subagent" as const,
    name: "Reviewer",
    blockId: "agent-row",
    address: { harness: "codex" as const, providerSessionId: "thread-1", id: "child-1" },
    reason: "message" as const,
  };
  const text = subagentRelayPrompt(author, "Check the shop");
  const current = await t.store.session(t.id);
  await t.store.save(
    {
      ...current,
      revision: current.revision + 1,
      session: { ...current.session, blocks: [{ id: "sent", role: "user", text, author }] },
    },
    { type: "test" },
  );
  const runtime = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  await expect(
    runtime.commandService.dispatch(
      { type: "send", commandId: "phone-retry", sessionId: t.id, text },
      { authorized: async () => true, principalId: "owner" },
    ),
  ).rejects.toMatchObject({ code: "CONTEXT_CHANGED", delivery: "not-sent" });
  expect(t.turns).toHaveLength(0);
  expect(await t.store.receiptStatus("phone-retry")).toBeFalsy();

  // The Host took this one before. Its repeat returns the receipt.
  const accepted = await t.engine.command({
    type: "send",
    commandId: "accepted-retry",
    sessionId: t.id,
    text,
  });
  await t.waitForTurnStart();
  await expect(
    runtime.commandService.dispatch(
      { type: "send", commandId: "accepted-retry", sessionId: t.id, text },
      { authorized: async () => true, principalId: "owner" },
    ),
  ).resolves.toEqual(accepted);
  expect(t.turns).toHaveLength(1);
  t.turns[0].finish();
});
