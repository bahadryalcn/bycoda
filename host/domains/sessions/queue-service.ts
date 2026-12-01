import {
  SessionsQueueGetParamsSchema,
  SessionsQueueChangeParamsSchema,
  SessionsQueueClaimParamsSchema,
  SessionsQueueFinishParamsSchema,
  SessionsQueueReleaseParamsSchema,
  SessionsQueueLeaseParamsSchema,
} from "../../../src/shared/model/host-contracts/session-queue";
import {
  assertDomainAuthority,
  HostDomainRefusalError,
  refuseHost,
  type HostDomainContext,
} from "../context";

export type SessionQueueAction = "get" | "change" | "claim" | "finish" | "release" | "lease";
export type SessionQueueParams = Record<string, unknown>;
export interface QueueDomainContext extends HostDomainContext {
  /** Authenticated request capability; token/principal credentials remain in composition. */
  exposeAttachments(ids: string[], params: SessionQueueParams): Promise<void>;
}
export interface QueueServiceSnapshot {
  messages: readonly { attachments: readonly { id: string }[] }[];
  claim?: { clientId: string; token?: string };
  settled?: { clientId: string; token?: string; accepted?: boolean; reaped?: boolean };
}
export interface SessionQueueServicePorts<
  Queue extends QueueServiceSnapshot,
  Attachment extends { id: string },
> {
  environmentId: string;
  transaction<T>(work: () => Promise<T>): Promise<T>;
  /** The stored status of the conversation, or the "not found" refusal. */
  sessionStatus(sessionId: string): Promise<string>;
  queues: {
    get(sessionId: string): Promise<Queue>;
    serve(
      action: SessionQueueAction,
      sessionId: string,
      clientId: string,
      params: SessionQueueParams,
      change?: { before: unknown; after: unknown },
    ): Promise<Queue>;
    /** The error when a change failed to merge, so nothing was stored; otherwise undefined. */
    mergeFailure(error: unknown): { cause: Error; retryable: boolean } | undefined;
  };
  attachments: {
    validateExposure(params: SessionQueueParams): Promise<void>;
    /** Existing attachment parse/resolution contract; never trust caller paths/ownership. */
    normalize(raw: unknown): Promise<Attachment[]>;
  };
}
const schemas = {
  get: SessionsQueueGetParamsSchema,
  change: SessionsQueueChangeParamsSchema,
  claim: SessionsQueueClaimParamsSchema,
  finish: SessionsQueueFinishParamsSchema,
  release: SessionsQueueReleaseParamsSchema,
  lease: SessionsQueueLeaseParamsSchema,
} as const;

/** SessionQueues remains the sole lease/epoch/CAS/merge owner, including get's side effects. */
export function createSessionQueueService<
  Queue extends QueueServiceSnapshot,
  Attachment extends { id: string },
>(ports: SessionQueueServicePorts<Queue, Attachment>) {
  const normalize = async (raw: unknown) => {
    if (!raw || typeof raw !== "object" || !Array.isArray((raw as { messages?: unknown }).messages))
      throw new HostDomainRefusalError("COMMAND_INVALID", "validation", false, "Invalid queue");
    const value = raw as Record<string, unknown> & { messages: Record<string, unknown>[] };
    const messages: Record<string, unknown>[] = [];
    // Sequential, so the first invalid message reports the same error as before.
    for (const message of value.messages)
      messages.push({
        ...message,
        attachments: (await ports.attachments.normalize(message.attachments)).map((file) => ({
          ...file,
          hostEnvironmentId: ports.environmentId,
        })),
      });
    return { ...value, messages };
  };
  const execute = async (
    action: SessionQueueAction,
    raw: SessionQueueParams,
    context: QueueDomainContext,
    options: { legacy?: boolean } = {},
  ): Promise<Queue> => {
    await assertDomainAuthority(context);
    // Only HTTP opts into historic coercions and unrelated extension fields.
    const params: SessionQueueParams = options.legacy ? raw : schemas[action].parse(raw);
    const id = String(params.sessionId ?? "");
    await ports.attachments.validateExposure(params);
    await assertDomainAuthority(context);
    // Every action needs the conversation to exist, which the host store answers directly.
    await ports.sessionStatus(id);
    await assertDomainAuthority(context);
    const clientId = params.clientId;
    if (typeof clientId !== "string" || !clientId || clientId.length > 200)
      throw new Error("Invalid queue client");
    const validateFinish = async () => {
      const current = await ports.queues.get(id);
      await assertDomainAuthority(context);
      if (current.claim?.clientId !== clientId && current.settled?.clientId !== clientId)
        throw new Error("Queued send belongs to another client.");
      if (typeof params.accepted !== "boolean") throw new Error("Invalid queue acknowledgement");
      const settled = current.settled;
      const replay =
        !settled?.reaped &&
        settled?.token === params.token &&
        settled?.clientId === clientId &&
        settled?.accepted === params.accepted;
      const deferred =
        params.deferred === true &&
        current.claim?.token === params.token &&
        current.claim?.clientId === clientId;
      if (params.accepted === false && !replay && !deferred) {
        const status = await ports.sessionStatus(id);
        await assertDomainAuthority(context);
        if (status === "running")
          throw new Error("Wait for the running turn before recovering its queued message.");
      }
    };
    const change =
      action === "change"
        ? { before: await normalize(params.before), after: await normalize(params.after) }
        : undefined;
    const work = async () => {
      // Admission may have waited behind another writer. Recheck at the actual owner.
      await assertDomainAuthority(context);
      if (action === "finish") await validateFinish();
      return ports.queues.serve(action, id, clientId, params, change);
    };
    const serving =
      action === "get" && params.leaseAware === true ? work() : ports.transaction(work);
    const result = await serving.catch((error: unknown) => {
      // The merge failed before anything was stored. Without a definite answer, the client
      // could only send the same change again.
      const failure = ports.queues.mergeFailure(error);
      throw failure
        ? refuseHost(failure.cause, "QUEUE_CHANGED", "conflict", failure.retryable)
        : error;
    });
    // A legacy get can still renew its lease. All reads recheck authority before exposing files.
    await assertDomainAuthority(context);
    await context.exposeAttachments(
      result.messages.flatMap((message) => message.attachments.map((file) => file.id)),
      params,
    );
    await assertDomainAuthority(context);
    return result;
  };
  return {
    get: (
      params: SessionQueueParams,
      context: QueueDomainContext,
      options?: { legacy?: boolean },
    ) => execute("get", params, context, options),
    change: (
      params: SessionQueueParams,
      context: QueueDomainContext,
      options?: { legacy?: boolean },
    ) => execute("change", params, context, options),
    claim: (
      params: SessionQueueParams,
      context: QueueDomainContext,
      options?: { legacy?: boolean },
    ) => execute("claim", params, context, options),
    finish: (
      params: SessionQueueParams,
      context: QueueDomainContext,
      options?: { legacy?: boolean },
    ) => execute("finish", params, context, options),
    release: (
      params: SessionQueueParams,
      context: QueueDomainContext,
      options?: { legacy?: boolean },
    ) => execute("release", params, context, options),
    lease: (
      params: SessionQueueParams,
      context: QueueDomainContext,
      options?: { legacy?: boolean },
    ) => execute("lease", params, context, options),
  };
}
