import { expect, it, vi } from "vitest";
import { SUBAGENT_MESSAGE_CAPABILITY } from "../../../shared/model/host-contracts/subagent-message";
import type { HostDescriptor, HostSession } from "./protocol";
import { sendSubagentMessage } from "./subagentMessage";

const message = {
  blockId: "block",
  agentId: "agent",
  messageId: "8ca190f8-9e1b-477d-9565-2fb1283ac578",
  text: "Hello",
};
const snapshot = { session: { id: "canonical" } } as HostSession;
const descriptor = { capabilities: [SUBAGENT_MESSAGE_CAPABILITY] } as unknown as HostDescriptor;
const send = (
  request: (method: string, params: unknown) => Promise<unknown>,
  host: HostDescriptor | undefined = descriptor,
) => sendSubagentMessage(message, { descriptor: host, snapshot, request: request as never });

it("sends the request to the conversation's own id on its Host", async () => {
  const request = vi.fn(async () => ({ messageId: message.messageId, state: "held" }));
  expect(await send(request)).toEqual({ state: "held" });
  expect(request).toHaveBeenCalledExactlyOnceWith("sessions.subagentMessage", {
    sessionId: "canonical",
    ...message,
  });
});

it("asks nothing of a Host without the capability", async () => {
  const request = vi.fn();
  expect(await send(request, { capabilities: [] } as unknown as HostDescriptor)).toMatchObject({
    state: "refused",
  });
  expect(request).not.toHaveBeenCalled();
});

it.each([
  [new Error("Host rejected request: this subagent changed"), "refused"],
  [Object.assign(new Error("No connection"), { code: "RPC_WS_UNAVAILABLE" }), "refused"],
  [new Error("RPC_WS_INTERRUPTED"), "unknown"],
  [new Error("Something else"), "unknown"],
])("sorts %s as %s", async (error, state) => {
  expect(
    await send(async () => {
      throw error;
    }),
  ).toEqual({ state, reason: error.message });
});

it("does not take an answer for another message as its own", async () => {
  expect(await send(async () => ({ messageId: "other", state: "queued" }))).toMatchObject({
    state: "unknown",
  });
});
