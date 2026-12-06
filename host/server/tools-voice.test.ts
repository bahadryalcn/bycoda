import { expect, it } from "vitest";
import { handleVoiceTools } from "./tools-voice";

const THREAD = "global-room";

/** A Global voice call whose envelope id differs from the operation id the model put in the input. */
async function dispatchGlobal(action: string, input: Record<string, unknown>) {
  const dispatched: { requestId: string; input: unknown }[] = [];
  const dependencies = new Proxy(
    {
      engine: { store: { environmentId: "host", authenticated: async () => true } },
      assistant: { threadBinding: async (id: string) => ({ id }) },
      assistantPorts: {
        roomManagement: async (call: { requestId: string; input: unknown }) => {
          dispatched.push({ requestId: call.requestId, input: call.input });
          return { value: { ok: true } };
        },
      },
    } as Record<string, unknown>,
    {
      get: (target, key) =>
        target[key as string] ?? new Proxy(() => undefined, { get: () => undefined }),
    },
  );
  const written: unknown[] = [];
  const request = {
    request: { headers: {} },
    token: "owner-token",
    tokenHash: "e".repeat(64),
    input: { method: "voice.tools.call" },
    params: { threadId: THREAD, family: "conversation", action, input, requestId: "envelope-id" },
    response: { destroyed: false, writableFinished: true, once: () => undefined },
    endResult: async (value: unknown, check: () => Promise<void>) => {
      await check();
      written.push(value);
    },
    result: undefined,
  };
  await expect(handleVoiceTools(dependencies as never, request as never)).resolves.toBe(true);
  expect(written).toEqual([{ ok: true }]);
  return dispatched;
}

it.each([
  ["remote.call", { grantId: "grant", requestId: "operation-id", action: "tasks.list", input: {} }],
  [
    "social.send.propose",
    {
      accountId: "account",
      projectId: null,
      requestId: "operation-id",
      action: "replies.send",
      entityId: "entity",
    },
  ],
])("dispatches a Global %s under the operation id inside its input", async (action, input) => {
  const dispatched = await dispatchGlobal(action, input);
  expect(dispatched).toEqual([{ requestId: "operation-id", input }]);
});

it("keeps the voice envelope id for a Global Inbox action", async () => {
  const dispatched = await dispatchGlobal("inbox.result", { requestId: "operation-id" });
  expect(dispatched.map((call) => call.requestId)).toEqual(["envelope-id"]);
});
