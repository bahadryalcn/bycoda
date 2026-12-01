import { afterEach, expect, it, vi } from "vitest";
import type { Block } from "../../src/features/sessions/model/session";
import {
  subagentMessageAuthor,
  subagentRelayPrompt,
} from "../../src/features/sessions/model/subagentRelay";
import { ProviderSessionChangedError } from "../../src/integrations/harness/core/providerSession";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { QueueDrainer } from "./queue-drainer";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const agent: Block = {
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
const author = subagentMessageAuthor(agent)!;
const text = subagentRelayPrompt(author, "Check the shop");

async function conversation() {
  const host = await setup();
  const current = await host.store.session(host.id);
  await host.store.save(
    {
      ...current,
      session: { ...current.session, providerSessionId: "thread-1", blocks: [agent] },
    },
    { type: "test" },
  );
  return host;
}

it("holds an unsent message with its reason when the provider session changed", async () => {
  const { engine, id, provider, queues, store } = await conversation();
  const drainer = new QueueDrainer(
    queues,
    { ready: async () => false, send: vi.fn(), transaction: (work) => work() },
    Date.now,
    false,
  );
  engine.onSettled = (session, outcome) => drainer.settled(session, outcome);
  const sent = vi.mocked(provider.send);
  sent.mockRejectedValueOnce(new ProviderSessionChangedError());
  await engine.withMessageAuthor(author, () =>
    engine.command({ type: "send", commandId: "relay", sessionId: id, text }),
  );
  const { runId } = await store.session(id);
  await vi.waitFor(async () => expect((await queues.get(id)).status).toBe("paused"));
  expect(sent).toHaveBeenCalledOnce();
  expect(sent.mock.calls[0][0]).toMatchObject({ requiredProviderSessionId: "thread-1" });
  expect(await queues.get(id)).toMatchObject({
    messages: [{ id: `subagent_message_${runId}`, text, author }],
    holdReason: expect.stringContaining("earlier provider session"),
  });
  await drainer.close();
});

it("queues nothing again after a failure that says nothing about the write", async () => {
  const { engine, id, provider, queues, store } = await conversation();
  vi.mocked(provider.send).mockRejectedValueOnce(new Error("connection lost"));
  await engine.withMessageAuthor(author, () =>
    engine.command({ type: "send", commandId: "relay", sessionId: id, text }),
  );
  await vi.waitFor(async () => expect((await store.session(id)).status).toBe("idle"));
  expect((await queues.get(id)).messages).toEqual([]);
});

it("leaves a steer queued when its provider session changes while it is prepared", async () => {
  const { engine, id, provider, queues, store, turns, waitForTurnStart } = await conversation();
  provider.steer = vi.fn(async () => {});
  let steering = false;
  provider.prepareOperationPolicy = vi.fn(async (input) => {
    if (steering)
      turns[0].input.onEvent({ type: "session.providerBound", providerSessionId: "thread-2" });
    return input;
  }) as typeof provider.prepareOperationPolicy;
  await engine.command({ type: "send", commandId: "first", sessionId: id, text: "Hello" });
  await waitForTurnStart();
  turns[0].input.onAccepted?.();
  const { runId } = await store.session(id);
  await queues.park(id, undefined, { id: "relay", text, attachments: [], author });
  steering = true;
  const { revision } = await queues.get(id);
  await engine.command(
    {
      type: "steer",
      commandId: "relay:steer",
      sessionId: id,
      runId,
      text,
      queued: { id: "relay", clientId: "host:subagent-message", revision },
    },
    undefined,
    { ownerClient: true },
  );
  await vi.waitFor(async () => {
    const queue = await queues.get(id);
    expect(queue.settled).toMatchObject({ accepted: false });
    expect(queue.claim).toBeUndefined();
  });
  expect(provider.steer).not.toHaveBeenCalled();
  expect((await queues.get(id)).messages).toMatchObject([{ id: "relay", author }]);
});
