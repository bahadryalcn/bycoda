import { afterEach, expect, it, vi } from "vitest";
import type { Block } from "../../src/features/sessions/model/session";
import { subagentRelayMessage } from "../../src/features/sessions/model/subagentRelay";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { assertSubagentTarget, sendSubagentMessage } from "./subagent-message";

const messageId = "8ca190f8-9e1b-477d-9565-2fb1283ac578";
const rowId = `subagent_message_${messageId}`;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function conversation() {
  const host = await setup();
  const block: Block = {
    id: "agent-row",
    role: "tool",
    text: "Review",
    tool: { callId: "spawn", kind: "agent", status: "completed" },
    agentRun: {
      name: "Reviewer",
      steps: [],
      address: { harness: "codex", providerSessionId: "thread-1", id: "child-1" },
    },
  };
  const change = async (session: Record<string, unknown>) => {
    const current = await host.store.session(host.id);
    await host.store.save(
      {
        ...current,
        revision: current.revision + 1,
        session: { ...current.session, ...session },
      },
      { type: "test" },
    );
  };
  await change({ providerSessionId: "thread-1", blocks: [block] });
  const params = {
    sessionId: host.id,
    blockId: block.id,
    agentId: "child-1",
    messageId,
    text: "Check $shop",
  };
  const send = (
    overrides: Partial<typeof params> = {},
    authorize: () => Promise<void> = async () => {},
  ) =>
    sendSubagentMessage(
      { ...params, ...overrides },
      { engine: host.engine, queues: host.queues, authorize },
    );
  const rows = async () => (await host.queues.get(host.id)).messages;
  return { ...host, change, send, rows };
}

it("adds one authored row, also when the request is repeated after the row is gone", async () => {
  const t = await conversation();
  const first = await t.send();
  expect(first).toEqual({ messageId, state: "queued" });
  const [row] = await t.rows();
  expect(row).toMatchObject({
    id: rowId,
    author: { kind: "subagent", blockId: "agent-row", address: { id: "child-1" } },
  });
  expect(row.text).not.toContain("$shop");
  expect(subagentRelayMessage(row.text)).toBe("Check $shop");
  expect(await t.send()).toEqual(first);
  expect(await t.rows()).toHaveLength(1);
  await t.queues.delete(t.id);
  expect(await t.send()).toEqual(first);
  expect(await t.rows()).toHaveLength(0);
  await expect(t.send({ text: "Changed" })).rejects.toThrow("different request");
});

it("adds neither the row nor the receipt when access is revoked meanwhile", async () => {
  const t = await conversation();
  let calls = 0;
  await expect(
    t.send({}, async () => {
      if (++calls === 3) throw new Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  expect(await t.rows()).toEqual([]);
  await t.send();
  expect(await t.rows()).toHaveLength(1);
});

it.each([
  [{ agentId: "child-2" }, {}, "subagent changed"],
  [{ blockId: "missing" }, {}, "no longer in the conversation"],
  [{ text: "  " }, {}, "Write a message"],
  [{}, { providerSessionId: "thread-2" }, "earlier provider session"],
  [{}, { inboxAsk: true }, "existing work owner"],
])("refuses %j with %j and adds nothing", async (params, session, reason) => {
  const t = await conversation();
  await t.change(session);
  await expect(t.send(params)).rejects.toThrow(reason);
  expect(await t.rows()).toEqual([]);
});

it("refuses an archived conversation", async () => {
  const t = await conversation();
  await t.engine.updateSession(t.id, { archived: true });
  await expect(t.send()).rejects.toThrow("archived");
});

it("checks a waiting row's subagent again before it is sent", async () => {
  const t = await conversation();
  await t.send();
  const [{ author }] = await t.rows();
  const { session } = await t.store.session(t.id);
  expect(() => assertSubagentTarget(author, session)).not.toThrow();
  expect(() => assertSubagentTarget(undefined, session)).not.toThrow();
  expect(() => assertSubagentTarget(author, { ...session, providerSessionId: "thread-2" })).toThrow(
    "earlier provider session",
  );
  expect(() => assertSubagentTarget(author, { ...session, blocks: [] })).toThrow(
    "no longer in the conversation",
  );
});

it("keeps the row queued when the running turn refuses the steer", async () => {
  const t = await conversation();
  t.provider.steer = vi.fn(async () => {});
  const started = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  const command = vi.fn(async () => {
    throw new Error("The turn ended");
  });
  const { session } = await t.store.session(t.id);
  await sendSubagentMessage(
    {
      sessionId: t.id,
      blockId: "agent-row",
      agentId: session.blocks.find((block) => block.id === "agent-row")!.agentRun!.address!.id,
      messageId,
      text: "Check",
    },
    {
      engine: { store: t.store, supportsSteer: () => true, command },
      queues: t.queues,
      authorize: async () => {},
    },
  );
  expect(command).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "steer",
      runId: started.runId,
      queued: expect.objectContaining({ id: rowId }),
    }),
    undefined,
    { ownerClient: true },
  );
  expect((await t.rows()).map((row) => row.id)).toEqual([rowId]);
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, started.runId);
});
