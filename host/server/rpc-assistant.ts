import { pairedAssistantDomain } from "./paired-assistant";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { HostDomainRefusalError, type HostDomainContext } from "../domains/context";
import { ownerDeviceActivity } from "../desktop/desktop-voice-activity";
import { ownerAtComputer } from "../desktop/owner-at-computer";
import { withOwnerWait } from "../voice/voice-owner-wait";
import { VoiceWindowRequestSchema } from "../../src/shared/model/host-contracts/voice-window";

type AssistantRequestBindings = Pick<
  ServerBindings,
  "assistant" | "engine" | "connections" | "conversationDesktop" | "desktop"
>;

/**
 * `assistant.request` of an owner device. HTTP and the socket share it, so an operation that works
 * on one transport works on the other: the desktop app sends all of its requests over the socket.
 */
export function assistantRequestOperation(dependencies: AssistantRequestBindings) {
  const request = pairedAssistantDomain(dependencies);
  return async (
    params: Record<string, unknown>,
    context: HostDomainContext,
    /** The transport proved that this computer's own app asks. */
    thisComputer = false,
  ): Promise<unknown> => {
    const { windows } = dependencies.connections;
    if (String(params.op).startsWith("voice.window.")) {
      const input = VoiceWindowRequestSchema.parse(params);
      const device = context.principalId;
      // Only the desktop app has a voice window. A phone has none.
      if (
        !device ||
        !(thisComputer || dependencies.conversationDesktop.isDesktop(device)) ||
        !(await context.authorized()) ||
        (await dependencies.assistant.threadBinding(input.threadId))?.id !== input.threadId
      )
        throw new HostDomainRefusalError(
          "COMMAND_INVALID",
          "validation",
          false,
          "A voice window requires the owner's desktop app and its conversation.",
        );
      return { voiceWindow: await windows.request(input, device, context) };
    }
    const run = () => request(params, context);
    const { op, threadId, idempotencyKey: taskId } = params;
    // The voice window is told at once when this request waits for the owner's approval.
    return op === "threads.send" && typeof threadId === "string" && typeof taskId === "string"
      ? withOwnerWait(() => windows.notify(threadId, { type: "waiting_owner", taskId }), run)
      : run();
  };
}

export async function handleAssistantRpc(
  dependencies: AssistantRequestBindings,
  request: OwnerRpcRequest,
): Promise<void> {
  switch (request.input.method) {
    case "assistant.request":
      // A page in a browser has no voice window. The socket admits no browser origin at all.
      if (String(request.params.op).startsWith("voice.window.") && request.request.headers.origin)
        throw new Error("A voice window requires the owner's desktop app and its conversation.");
      request.result = await assistantRequestOperation(dependencies)(
        request.params,
        request.domainContext,
        request.thisComputer,
      );
      break;
    // The owner is using bycoda on another device; availability here reads Here.
    case "assistant.ownerActive":
      ownerDeviceActivity.record();
      ownerAtComputer.noteElsewhere();
      dependencies.assistant.refreshPresenceSoon();
      request.result = { ok: true };
      break;
  }
}
