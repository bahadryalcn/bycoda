import { z } from "zod";
import { IdentifierSchema } from "./schemas";

/** The running run that has Operator, for every client of the owner to show. */
export const SessionOperatorGetParamsSchema = z.strictObject({ sessionId: IdentifierSchema });
export const SessionOperatorGetResultSchema = z.strictObject({
  runId: IdentifierSchema.nullable(),
});

/** Turns Operator off for exactly this run. `ended` is false when it was already off. */
export const SessionOperatorEndParamsSchema = z.strictObject({
  sessionId: IdentifierSchema,
  runId: IdentifierSchema,
});
export const SessionOperatorEndResultSchema = z.strictObject({ ended: z.boolean() });

/**
 * Says that this client can show and turn off Operator for one `/operator` message. Call it
 * before the message is sent or queued. `messageId` is its command id, or its queue row id. It
 * gives no approval: the Host only refuses an Operator message without it.
 */
export const SessionOperatorPrepareParamsSchema = z.strictObject({
  sessionId: IdentifierSchema,
  messageId: IdentifierSchema,
  text: z.string().min(1).max(1_000_000),
});
export const SessionOperatorPrepareResultSchema = z.strictObject({ prepared: z.literal(true) });
