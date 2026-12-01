import { z } from "zod";
import { IdentifierSchema, SafeCounterSchema } from "./schemas";

/** The Host makes a new conversation from its full history, up to one reply. */
export const SESSION_BRANCH_CAPABILITY = "sessions.branch.v1";

/**
 * `sessionId` is the source, which never changes. A repeated `commandId` returns the same new
 * conversation; the receipt names it.
 */
export const BranchCommandSchema = z.strictObject({
  type: z.literal("branch"),
  commandId: IdentifierSchema,
  sessionId: IdentifierSchema,
  /** The last reply the new conversation keeps. */
  blockId: IdentifierSchema,
  /** The revision the owner saw. The reply must not have changed since. */
  expectedRevision: SafeCounterSchema,
  authorityGeneration: SafeCounterSchema.min(1).optional(),
});
export type BranchCommand = z.infer<typeof BranchCommandSchema>;
