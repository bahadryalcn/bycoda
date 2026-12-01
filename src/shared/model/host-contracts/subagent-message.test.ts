import { expect, it } from "vitest";
import {
  SUBAGENT_MESSAGE_LIMIT,
  SubagentMessageParamsSchema,
  SubagentMessageResultSchema,
} from "./subagent-message";

const params = {
  sessionId: "session",
  blockId: "block",
  agentId: "agent",
  messageId: "8ca190f8-9e1b-477d-9565-2fb1283ac578",
  text: "Hello",
};

it("accepts only a complete, bounded request", () => {
  expect(SubagentMessageParamsSchema.parse(params)).toEqual(params);
  for (const change of [
    { messageId: "message" },
    { agentId: "" },
    { text: "" },
    { text: "x".repeat(SUBAGENT_MESSAGE_LIMIT + 1) },
    { author: { kind: "owner" } },
  ])
    expect(SubagentMessageParamsSchema.safeParse({ ...params, ...change }).success).toBe(false);
});

it("never reports a delivery", () => {
  const result = { messageId: params.messageId, state: "queued" };
  expect(SubagentMessageResultSchema.parse(result)).toEqual(result);
  expect(SubagentMessageResultSchema.safeParse({ ...result, state: "delivered" }).success).toBe(
    false,
  );
});
