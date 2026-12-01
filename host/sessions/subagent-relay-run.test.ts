import { afterEach, expect, it } from "vitest";
import type { Block } from "../../src/features/sessions/model/session";
import {
  subagentMessageAuthor,
  subagentRelayPrompt,
} from "../../src/features/sessions/model/subagentRelay";
import { ProviderSessionChangedError } from "../../src/integrations/harness/core/providerSession";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { relayProviderSession, requeueUnsentRelay } from "./subagent-relay-run";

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
  const sent: Block = { id: "sent", role: "user", text, author };
  const value = {
    ...current,
    session: { ...current.session, providerSessionId: "thread-1", blocks: [agent, sent] },
  };
  return { ...host, value };
}

it("names the required provider session only for a subagent message that can still reach it", async () => {
  const { session } = (await conversation()).value;
  expect(relayProviderSession(author, session)).toBe("thread-1");
  expect(relayProviderSession(undefined, session, true)).toBeUndefined();
  expect(() => relayProviderSession(author, session, true)).toThrow(ProviderSessionChangedError);
  expect(() => relayProviderSession(author, { ...session, providerSessionId: "thread-2" })).toThrow(
    ProviderSessionChangedError,
  );
});

it("puts an unsent message back once, under a new id and with its author", async () => {
  const { id, queues, value } = await conversation();
  const run = { runId: "run", userBlockId: "sent", failure: new ProviderSessionChangedError() };
  await requeueUnsentRelay(queues, value, run);
  await requeueUnsentRelay(queues, value, run);
  expect((await queues.get(id)).messages).toMatchObject([
    { id: "subagent_message_run", text, author },
  ]);
  // Once the owner removed it, it stays removed.
  await queues.consumed(id, "subagent_message_run");
  await requeueUnsentRelay(queues, value, run);
  expect((await queues.get(id)).messages).toEqual([]);
});

it("puts nothing back after another failure or for an ordinary message", async () => {
  const { id, queues, value } = await conversation();
  const run = { runId: "run", userBlockId: "sent", failure: new Error("connection lost") };
  await requeueUnsentRelay(queues, value, run);
  const ordinary: Block = { id: "sent", role: "user", text: "Hello" };
  await requeueUnsentRelay(
    queues,
    { ...value, session: { ...value.session, blocks: [ordinary] } },
    { ...run, failure: new ProviderSessionChangedError() },
  );
  expect((await queues.get(id)).messages).toEqual([]);
});
