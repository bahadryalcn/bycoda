import { z } from "zod";
import { IdentifierSchema, WIRE_UUID_V4_PATTERN } from "./schemas";

export const SUBAGENT_MESSAGE_CAPABILITY = "sessions.subagentMessage.v1";
export const SUBAGENT_MESSAGE_LIMIT = 32_000;

/** A message from the owner to one provider subagent of a conversation. */
export const SubagentMessageParamsSchema = z.strictObject({
  sessionId: IdentifierSchema,
  blockId: IdentifierSchema,
  /** The address the owner saw. The Host refuses when the block names another subagent now. */
  agentId: IdentifierSchema,
  /** Stays the same when the request is repeated, so the message is added at most once. */
  messageId: z.string().regex(WIRE_UUID_V4_PATTERN),
  text: z.string().min(1).max(SUBAGENT_MESSAGE_LIMIT),
});

/**
 * The request is in the parent's queue, and nothing more is known yet. `held`: the queue is
 * paused, so it waits for the owner unless it joins a running turn.
 */
export const SubagentMessageResultSchema = z.strictObject({
  messageId: z.string(),
  state: z.enum(["queued", "held"]),
});

export type SubagentMessageParams = z.output<typeof SubagentMessageParamsSchema>;
export type SubagentMessageResult = z.output<typeof SubagentMessageResultSchema>;

export const SUBAGENT_MESSAGE_RPC = {
  "sessions.subagentMessage": {
    params: SubagentMessageParamsSchema,
    result: SubagentMessageResultSchema,
    query: false,
  },
} as const;
