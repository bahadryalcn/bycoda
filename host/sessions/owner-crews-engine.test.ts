import { afterEach, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { sessionOperatorRpc } from "../operator/operator-control";
import { createConversationRuntime } from "../server/conversation";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const own = { ownerClient: true } as const;
const text = "/operator Ask @crews:release-team";

/** A chat with Operator on, the real crew step and fake crew starts. */
async function chat() {
  const context = await setup("claude");
  context.engine.operatorOn = true;
  context.provider.steer = vi.fn(async () => {});
  const member = { id: "member-1", name: "Reviewer", handle: "reviewer" };
  const crews = {
    list: vi.fn(async () => ({
      agents: [member],
      definitions: [{ id: "host:release", name: "Release Team", agents: [member] }],
    })),
    call: vi.fn(async (..._args: unknown[]) => ({ taskId: "task-1" })),
    startRun: vi.fn(async (..._args: unknown[]) => ({ id: "run-1" })),
  };
  createConversationRuntime({ engine: context.engine, crews } as never);
  const send = async (
    commandId: string,
    message = text,
    extra: { queued?: { id: string; clientId: string; revision: number } } = {},
  ) => {
    await sessionOperatorRpc.prepare(
      context.store,
      { sessionId: context.id, messageId: extra.queued?.id ?? commandId, text: message },
      { authorized: async () => true },
    );
    return context.engine.command(
      { type: "send", commandId, sessionId: context.id, text: message, ...extra },
      undefined,
      own,
    );
  };
  const fail = async (...message: Parameters<typeof send>) => {
    vi.mocked(context.provider.send).mockRejectedValueOnce(new Error("Lost connection"));
    const { runId } = await send(...message);
    await context.engine.waitForRun(context.id, runId);
  };
  let stopped = 0;
  const stop = async (...message: Parameters<typeof send>) => {
    const { runId } = await send(...message);
    await context.waitForTurnStart(++stopped);
    await context.engine.command({
      type: "cancel",
      commandId: `stop-${stopped}`,
      sessionId: context.id,
      runId,
    });
    await context.engine.waitForRun(context.id, runId);
  };
  return { ...context, crews, send, fail, stop };
}

it.each(["fail", "stop"] as const)(
  "starts an Operator message's crew once through retries after %s",
  async (end) => {
    const t = await chat();
    for (const id of ["m1", "m2", "m3"]) await t[end](id);
    const [first, ...again] = t.crews.startRun.mock.calls;
    expect(first!.slice(1, 3)).toEqual(["host:release", "Ask @crews:release-team"]);
    expect(again).toEqual([first, first]);
  },
);

it("starts the crew of a queued Operator row once when its turn is retried", async () => {
  const t = await chat();
  await t.queues.park(t.id, undefined, { id: "row", text, attachments: [] });
  await t.fail("m1", text, { queued: { id: "row", clientId: "remote:a", revision: 1 } });
  await t.fail("m2");
  const [first, again] = t.crews.startRun.mock.calls;
  expect(first![2]).toBe("Ask @crews:release-team");
  expect(again).toEqual(first);
});

it("starts each crew and member once when a steered Operator retry is retried", async () => {
  const t = await chat();
  await t.fail("m1");
  const turns: { input: SendTurnInput; fail(): void }[] = [];
  vi.mocked(t.provider.send).mockImplementationOnce(
    (input) =>
      new Promise<void>((_resolve, reject) => {
        turns.push({ input, fail: () => reject(new Error("Lost connection")) });
      }),
  );
  const { runId } = await t.send("m2");
  await vi.waitFor(() => expect(turns).toHaveLength(1));
  turns[0]!.input.onAccepted?.();
  const steer = "Also @crews:reviewer";
  await t.engine.command(
    { type: "steer", commandId: "s1", sessionId: t.id, runId: runId!, text: steer },
    undefined,
    own,
  );
  await vi.waitFor(async () => {
    const { blocks } = (await t.store.session(t.id)).session;
    const block = blocks.find(({ id }) => id === "s1");
    expect(block).toBeDefined();
    expect(block!.draft).toBeFalsy();
  });
  turns[0]!.fail();
  await t.engine.waitForRun(t.id, runId);

  for (const id of ["m3", "m4"]) await t.fail(id, `${text}\n\n${steer}`);
  const [run, ...runs] = t.crews.startRun.mock.calls;
  expect(run![2]).toBe("Ask @crews:release-team");
  expect(runs).toEqual([run, run, run]);
  const [asked, ...asks] = t.crews.call.mock.calls;
  expect(asked![1]).toMatchObject({ memberId: "member-1", prompt: steer });
  expect(asks).toEqual([asked, asked]);
});
