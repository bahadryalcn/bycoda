import { z } from "zod";
import { PullRequestWakeNotificationSchema } from "./pull-requests";
import { SessionProviderSchema } from "./session-commands";

const id = z.string().min(1);
/** Names, titles and free reasons have no limit: a stored row must stay readable and unchanged. */
const text = z.string();
const assistantReason = z.enum(["nudge", "answer", "steer", "kickoff"]);

/**
 * Who wrote a message that the owner did not write. The Host stamps it; an owner client can never
 * set it. Every kind the Host can store is here, because a reader that refuses one of them cannot
 * read the whole queue. It is display information, never permission.
 */
export const SessionMessageAuthorSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("assistant-room"),
    name: text,
    threadId: id,
    reason: z.enum(["kickoff", "message"]),
    operationId: id,
  }),
  z.strictObject({
    kind: z.literal("assistant-manual"),
    name: text,
    supervisionId: id,
    reason: assistantReason,
    operationId: id,
    activityId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("assistant"),
    name: text,
    jobId: id,
    reason: assistantReason,
    operationId: id,
    activityId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("delegation"),
    runId: id,
    title: text,
    reason: z.enum(["completion", "message"]),
  }),
  z.strictObject({
    kind: z.literal("subagent"),
    name: text,
    blockId: id,
    address: z.strictObject({ harness: SessionProviderSchema, providerSessionId: id, id }),
    reason: z.literal("message"),
  }),
  z.strictObject({
    kind: z.enum(["task", "automation", "steward", "conversation"]),
    id,
    name: text,
    reason: text,
    operationId: id.optional(),
    /** A pull request watch wake (`reason: "pr-watch"`): what each watched pull request did. */
    pullRequests: z.array(PullRequestWakeNotificationSchema).max(10).optional(),
  }),
]);
