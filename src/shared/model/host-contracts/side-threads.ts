import { z } from "zod";
import type { HostRpcMethodDefinition } from "./methods";
import {
  IdentifierSchema,
  JsonObjectSchema,
  WIRE_CLIENT_MESSAGE_ID_PATTERN,
  WIRE_UUID_V4_PATTERN,
} from "./schemas";

/** Side questions (`/btw`) whose threads the Host stores and whose answers it streams. */
export const SIDE_THREADS_CAPABILITY = "sessions.sideThreads.v1";

export const SIDE_THREAD_LIMITS = {
  /** Characters of one question. */
  text: 16_000,
  /** Characters kept of one answer. */
  answer: 64_000,
  /** Side questions kept per conversation. */
  threads: 40,
  /** Stored characters of one side question. Past this it takes no further questions. */
  threadChars: 400_000,
  /** Stored characters of all side questions of one conversation. */
  sessionChars: 3_500_000,
  /** Longest held read, below the WebSocket response limit of 12 seconds. */
  waitMs: 8_000,
} as const;

const Uuid = z.string().regex(WIRE_UUID_V4_PATTERN);
/** Version 7 ids carry their time, so the Host can refuse one that is too old to replay. */
const RequestId = z.string().regex(WIRE_CLIENT_MESSAGE_ID_PATTERN);
const Model = z.string().min(1).max(500);
/** Wire schemas cannot carry a custom refinement: `host/side-chat/rpc.ts` limits the entries. */
const ModelSettings = z.record(z.string().max(200), z.string().max(8_000));
const Target = { sessionId: IdentifierSchema, threadId: Uuid };

export const SideThreadsReadParamsSchema = z.strictObject({
  sessionId: IdentifierSchema,
  /** The last result's epoch and revision. Only what changed since then comes back. */
  epoch: z.string().max(100).optional(),
  afterRevision: z.number().int().nonnegative().optional(),
  /** Holds the read until something changes. Only used with a current epoch and revision. */
  waitMs: z.number().int().min(0).max(SIDE_THREAD_LIMITS.waitMs).optional(),
});

/** `BtwThread`, with the turn it was asked about and the run that answers it now. */
export const SideThreadSchema = z.strictObject({
  id: Uuid,
  /** The user message that starts the turn. It may be outside the loaded part of the chat. */
  turnId: z.string(),
  sourceEndBlockId: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  status: z.enum(["running", "ready", "error"]),
  /** Only while running. Stop names it, so a late Stop cannot end a newer run. */
  runId: Uuid.optional(),
  messages: z.array(
    z.strictObject({
      id: z.string(),
      role: z.enum(["user", "assistant"]),
      text: z.string(),
      createdAt: z.number(),
      blocks: z.array(JsonObjectSchema).optional(),
    }),
  ),
  harness: z.string().optional(),
  model: z.string().optional(),
  modelSettings: z.record(z.string(), z.string()).optional(),
  error: z.string().optional(),
  errorCode: z.string().optional(),
  pendingBlocks: z.array(JsonObjectSchema).optional(),
});

export const SideThreadsReadResultSchema = z.strictObject({
  /** Changes when the Host restarts. Revisions of different epochs cannot be compared. */
  epoch: z.string(),
  revision: z.number(),
  /** Every side question that exists. One that is missing here was deleted. */
  ids: z.array(Uuid),
  /** New, or changed in more than their live answer. Each comes whole. */
  threads: z.array(SideThreadSchema),
  /**
   * Threads where only the live answer changed: its whole activity, without the stored messages.
   * It belongs to this run only, so a client whose thread names another run ignores it.
   */
  live: z.array(
    z.strictObject({ threadId: Uuid, runId: Uuid, pendingBlocks: z.array(JsonObjectSchema) }),
  ),
});

export const SideThreadsChangeParamsSchema = z.discriminatedUnion("action", [
  /** Starts a side question, or adds to it when `threadId` already exists. */
  z.strictObject({
    action: z.literal("ask"),
    ...Target,
    /** Stays the same when the request is repeated. A refused request needs a new one. */
    requestId: RequestId,
    /** Stays the same for this question, also with a new `requestId`. */
    messageId: RequestId,
    text: z.string().min(1).max(SIDE_THREAD_LIMITS.text),
    /** The turn to ask about. Without it, the Host takes its latest finished turn. */
    turnId: IdentifierSchema.optional(),
    model: Model.optional(),
    modelSettings: ModelSettings.optional(),
  }),
  /** Answers the last question again after an error. A new try needs a new `requestId`. */
  z.strictObject({ action: z.literal("retry"), ...Target, requestId: RequestId }),
  z.strictObject({ action: z.literal("stop"), ...Target, runId: Uuid }),
  /** Also valid for an id the Host has not seen: an ask that arrives later is refused. */
  z.strictObject({ action: z.literal("delete"), ...Target }),
  z.strictObject({
    action: z.literal("model"),
    ...Target,
    model: Model,
    modelSettings: ModelSettings,
  }),
]);

/** The state after the change, or the current one when the request was already accepted. */
export const SideThreadsChangeResultSchema = z.strictObject({
  status: z.enum(["running", "ready", "error", "deleted"]),
});

export type SideThread = z.output<typeof SideThreadSchema>;
export type SideThreadsReadParams = z.output<typeof SideThreadsReadParamsSchema>;
export type SideThreadsReadResult = z.output<typeof SideThreadsReadResultSchema>;
export type SideThreadsChange = z.output<typeof SideThreadsChangeParamsSchema>;
export type SideThreadsChangeResult = z.output<typeof SideThreadsChangeResultSchema>;

export const SIDE_THREADS_RPC = {
  "sessions.sideThreads.read": {
    params: SideThreadsReadParamsSchema,
    result: SideThreadsReadResultSchema,
    query: true,
  },
  "sessions.sideThreads.change": {
    params: SideThreadsChangeParamsSchema,
    result: SideThreadsChangeResultSchema,
    query: false,
  },
} as const;

/** The caller passes its workflow builder in, as `sessionLifecycleMethods` does. */
export function sideThreadsMethods(
  workflow: (
    requiredCapability: string,
    params: z.ZodType,
    result: z.ZodType,
    query?: boolean,
  ) => HostRpcMethodDefinition,
) {
  const operation = (method: keyof typeof SIDE_THREADS_RPC): HostRpcMethodDefinition => {
    const schema = SIDE_THREADS_RPC[method];
    return workflow(SIDE_THREADS_CAPABILITY, schema.params, schema.result, schema.query);
  };
  return {
    "sessions.sideThreads.read": operation("sessions.sideThreads.read"),
    "sessions.sideThreads.change": operation("sessions.sideThreads.change"),
  };
}
