import { pairedAssistantDomain } from "./paired-assistant";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { ownerDeviceActivity } from "../desktop/desktop-voice-activity";
import { ownerAtComputer } from "../desktop/owner-at-computer";
import { withOwnerWait } from "../voice/voice-owner-wait";
import { VoiceWindowRequestSchema } from "../../src/shared/model/host-contracts/voice-window";
export async function handleAssistantRpc(
  dependencies: Pick<
    ServerBindings,
    "assistant" | "engine" | "connections" | "conversationDesktop" | "desktop"
  >,
  request: OwnerRpcRequest,
): Promise<void> {
  const { params, domainContext } = request;
  switch (request.input.method) {
    case "assistant.request": {
      const { windows } = dependencies.connections;
      if (String(params.op).startsWith("voice.window.")) {
        const input = VoiceWindowRequestSchema.parse(params);
        const device = domainContext.principalId;
        // Only the desktop app has a voice window. A phone, or a page in a browser, has none.
        if (
          !device ||
          request.request.headers.origin ||
          !(request.thisComputer || dependencies.conversationDesktop.isDesktop(device)) ||
          !(await domainContext.authorized()) ||
          (await dependencies.assistant.threadBinding(input.threadId))?.id !== input.threadId
        )
          throw new Error("A voice window requires the owner's desktop app and its conversation.");
        request.result = { voiceWindow: await windows.request(input, device, domainContext) };
        break;
      }
      const run = () => pairedAssistantDomain(dependencies)(params, domainContext);
      const { op, threadId, idempotencyKey: taskId } = params;
      // The voice window is told at once when this request waits for the owner's approval.
      request.result =
        op === "threads.send" && typeof threadId === "string" && typeof taskId === "string"
          ? await withOwnerWait(
              () => windows.notify(threadId, { type: "waiting_owner", taskId }),
              run,
            )
          : await run();
      break;
    }
    // The owner is using bycoda on another device; availability here reads Here.
    case "assistant.ownerActive":
      ownerDeviceActivity.record();
      ownerAtComputer.noteElsewhere();
      dependencies.assistant.refreshPresenceSoon();
      request.result = { ok: true };
      break;
  }
}
