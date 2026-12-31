import type {
  VoiceWindowImage,
  VoiceWindowItem,
  VoiceWindowRequest,
  VoiceWindowTool,
} from "../../../shared/model/host-contracts/voice-window";
import { VOICE_WINDOW_MAX_OUTPUT } from "../../../shared/model/host-contracts/voice-window";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { voiceErrorReason } from "./voiceAssistantNotices";
import { boundToolOutput } from "./voiceToolOutput";
import { windowImageSlot, type ImageReceipt } from "./voiceWindowImage";

export type VoiceWindowCall = {
  /** False once nobody waits for it: the Host gave it up, or the voice call ended. */
  active(): boolean;
  /** The assistant that asks can look at a picture. */
  images: boolean;
  /** Sends a picture (data URL) beside the answer. Its bytes never belong into the output. */
  attachImage(dataUrl: string): Promise<ImageReceipt>;
  waitForOwner(): void;
};
type WindowReply = {
  output: unknown;
  projectPaths: string[];
  /** Closing the voice window also stops this loop. Return its receipt first. */
  afterReply?(): void;
};
export type VoiceWindowPorts = {
  tools(): VoiceWindowTool[];
  run(name: string, input: Record<string, unknown>, call: VoiceWindowCall): Promise<WindowReply>;
};
export type VoiceWindowLoop = { stop(): void };

const RETRY_MS = 1_000;
const RETRY_MAX_MS = 10_000;
/** A Host without voice windows, or one that refuses this device, is not asked forever. */
const FAILURES = 5;

/**
 * Offers this window to the assistant while it works for the voice call: it runs what only the open
 * window can do and hears about progress. Nothing polls while no work runs.
 */
export function listenAsVoiceWindow(options: {
  threadId: string;
  request(input: VoiceWindowRequest): Promise<{ voiceWindow?: { items: VoiceWindowItem[] } }>;
  ports: VoiceWindowPorts;
  step(taskId: string, action: string): void;
  ownerWait(taskId?: string): void;
}): VoiceWindowLoop {
  const { threadId, request, ports } = options;
  const windowId = newRequestId();
  const calls = new Map<string, { active: boolean }>();
  let after = 0;
  let sentTools = "";
  let stopped = false;
  let wake: (() => void) | undefined;
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  async function answer(callId: string, reply: WindowReply, image?: VoiceWindowImage) {
    let output: string;
    try {
      output = JSON.stringify(reply.output ?? {});
    } catch {
      output = JSON.stringify({ status: "uncertain", error: "The result could not be read." });
    }
    const input: VoiceWindowRequest = {
      op: "voice.window.reply",
      threadId,
      windowId,
      callId,
      output: boundToolOutput(output, VOICE_WINDOW_MAX_OUTPUT),
      ...(image ? { image } : {}),
      projectPaths: reply.projectPaths.slice(0, 1_000),
    };
    // The Host reads a lost answer as an unknown outcome, so it is worth a few tries.
    for (let attempt = 1; ; attempt++)
      try {
        await request(input);
        return;
      } catch {
        if (stopped || attempt === FAILURES) return;
        await pause(RETRY_MS * attempt);
      }
  }

  function take(item: Extract<VoiceWindowItem, { type: "call" }>) {
    if (calls.has(item.callId)) return;
    const call = { active: true };
    calls.set(item.callId, call);
    if (calls.size > 200) calls.delete(calls.keys().next().value!);
    void (async () => {
      let reply: WindowReply;
      const picture = windowImageSlot();
      try {
        reply = await ports.run(item.name, JSON.parse(item.input) as Record<string, unknown>, {
          active: () => call.active && !stopped,
          images: item.images === true,
          attachImage: (dataUrl) => picture.attach(dataUrl),
          waitForOwner: () => {
            options.ownerWait();
            request({
              op: "voice.window.reply",
              threadId,
              windowId,
              callId: item.callId,
              waitsForOwner: true,
            }).catch(() => {
              /* The Host then ends the call at its own limit. */
            });
          },
        });
      } catch (error) {
        const detail = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
        reply = {
          output: {
            status: detail.effect === "none" ? "failed" : "uncertain",
            error: voiceErrorReason(error),
          },
          projectPaths: [],
        };
      }
      if (call.active && !stopped) {
        await answer(item.callId, reply, picture.image);
        if (call.active && !stopped) reply.afterReply?.();
      }
    })().catch(() => {
      /* The Host ends an unanswered call at its own limit. */
    });
  }

  void (async () => {
    let failures = 0;
    while (!stopped) {
      const tools = ports.tools();
      const signature = JSON.stringify(tools);
      let items: VoiceWindowItem[];
      try {
        const response = await request({
          op: "voice.window.next",
          threadId,
          windowId,
          after,
          ...(signature === sentTools ? {} : { tools }),
        });
        // An answer without a window comes at once, so asking again would never pause.
        if (!response.voiceWindow) throw new Error("This Host has no voice windows.");
        items = response.voiceWindow.items;
        sentTools = signature;
        failures = 0;
      } catch {
        // The Host may have restarted and forgotten what this window offers.
        sentTools = "";
        if (stopped || ++failures >= FAILURES) return;
        await pause(Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (failures - 1)));
        continue;
      }
      for (const item of items) {
        if (stopped || item.seq <= after) continue;
        after = item.seq;
        if (item.type === "step") options.step(item.taskId, item.action);
        else if (item.type === "waiting_owner") options.ownerWait(item.taskId);
        else if (item.type === "call") take(item);
        else {
          const call = calls.get(item.callId);
          if (call) call.active = false;
        }
      }
    }
  })().catch(() => {
    /* Each step above handles its own failure. */
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      wake?.();
      request({ op: "voice.window.close", threadId, windowId }).catch(() => {
        /* The Host drops a silent window by itself. */
      });
    },
  };
}
