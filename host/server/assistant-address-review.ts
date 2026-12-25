import { z } from "zod";
import { namedByOwner, outboundAddresses } from "../../src/shared/model/outboundAddresses";
import {
  ADDRESS_REVIEW_LIMIT_MS,
  roomOperationReadOnly,
} from "../assistant/management/assistant-permissions";
import { withoutVoiceCallBudget } from "../voice/voice-call-budget";
import { AddressReviewError, VoiceToolError } from "../voice/voice-tool-error";
import { askOwner, type ApprovalSource } from "./assistant-approval";
import type { ServerBindings } from "./bindings";

type Services = Pick<
  ServerBindings,
  "assistant" | "connections" | "conversationDesktop" | "engine" | "featureMeta"
>;

export type AddressedCall = {
  family: string;
  action: string;
  input: unknown;
  requestId: string;
  threadId?: string;
  projectId?: string;
  sessionId?: string;
};

type Provenance = {
  /** An unattended run's instruction, or speech whose transcript may still be on its way. */
  ownerText?: string;
};

/** The call's addresses that neither the owner's own words nor a search in this conversation gave. */
export async function unknownAddresses(
  services: Pick<Services, "assistant" | "connections">,
  call: Pick<AddressedCall, "action" | "input" | "threadId">,
  { ownerText }: Provenance = {},
): Promise<string[]> {
  const found = outboundAddresses(call);
  if (!found.length) return [];
  const { threadId } = call;
  const texts = [
    ...(threadId ? await services.assistant.ownerMessageTexts(threadId) : []),
    ...(ownerText ? [ownerText] : []),
  ];
  return found
    .filter(
      (item) =>
        !(threadId && services.connections.webSources.has(threadId, item.key)) &&
        !namedByOwner(item, texts),
    )
    .map((item) => item.address);
}

async function approvalSource(services: Services, call: AddressedCall): Promise<ApprovalSource> {
  const { threadId, projectId, sessionId } = call;
  if (threadId && !projectId)
    return { threadId, environmentId: services.engine.store.environmentId };
  if (!projectId) throw new Error("An address review needs its conversation.");
  const { cwd } = await services.engine.store.project(projectId);
  if (threadId)
    return {
      principal: { kind: "assistant-thread", threadId, projectId, provider: "assistant" },
      cwd,
    };
  if (!sessionId) throw new Error("An address review needs its conversation.");
  const { session } = await services.featureMeta(sessionId);
  return { principal: { kind: "session", sessionId, projectId, provider: session.harness }, cwd };
}

/**
 * Before any voice or Room call runs: asks the owner about addresses that could carry private data
 * out. `callAssistantService` asks for its own calls. Throws before any effect when not approved.
 */
export async function reviewCallAddresses(
  services: Services,
  call: AddressedCall,
  context: { authorized: () => Promise<boolean>; signal?: AbortSignal } & Provenance,
): Promise<void> {
  if (call.family !== "conversation" || roomOperationReadOnly(call)) return;
  const addresses = await unknownAddresses(services, call, context);
  if (!addresses.length) return;
  const limit = AbortSignal.timeout(ADDRESS_REVIEW_LIMIT_MS);
  const signal = AbortSignal.any([
    services.connections.signal,
    limit,
    ...(context.signal ? [context.signal] : []),
  ]);
  try {
    // The time the owner takes is not the call's own work.
    const approved = await withoutVoiceCallBudget(async () =>
      askOwner(
        services.conversationDesktop,
        await approvalSource(services, call),
        {
          // The one approval that no permission level answers for an address.
          action: "web.read",
          requestId: call.requestId,
          fields: { addresses, usedBy: call.action },
          reviewed: [call.action, call.input],
        },
        {
          signal,
          timeoutMs: ADDRESS_REVIEW_LIMIT_MS,
          expired: () => limit.aborted,
          authorized: async () =>
            !signal.aborted && (await context.authorized()) && !signal.aborted,
        },
      ),
    );
    if (approved) return;
  } catch (error) {
    if (error instanceof VoiceToolError) throw new AddressReviewError(error.code);
    throw error;
  }
  throw new AddressReviewError("INTENT_REFUSED");
}

const clientToolReview = z.object({
  threadId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(300),
  input: z.strictObject({ tool: z.string().min(1).max(200), content: z.unknown() }),
});
/**
 * The voice client starts jobs, reminders and coding work itself. It sends their content here first,
 * so the same check covers them.
 */
export async function reviewClientTool(
  services: Services,
  params: unknown,
  context: { authorized: () => Promise<boolean>; signal?: AbortSignal },
): Promise<{ approved: true }> {
  const parsed = clientToolReview.safeParse(params);
  const thread = parsed.data && (await services.assistant.threadBinding(parsed.data.threadId));
  if (!parsed.data || !thread)
    throw new VoiceToolError("VOICE_TOOL_INVALID_PARAMS", "Invalid address review.", true);
  const { requestId, input } = parsed.data;
  await reviewCallAddresses(
    services,
    {
      family: "conversation",
      action: input.tool,
      input: input.content,
      requestId,
      threadId: thread.id,
      ...(thread.projectId ? { projectId: thread.projectId } : {}),
    },
    context,
  );
  return { approved: true };
}
