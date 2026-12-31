import { WebSocket } from "ws";
import { relayRecap } from "../../host/voice/voice-realtime-relay";
import { createRealtimeSecret } from "../../host/voice/voice";
import {
  realtimeSessionPayload,
  type RealtimeProvider,
} from "../../src/shared/model/voice-realtime/realtimeSession";
import { TalkerWork } from "../../src/shared/model/voice-realtime/talkerWork";
import {
  TALKER_TOOLS,
  voiceRelayInstructions,
} from "../../src/shared/model/voice-realtime/voiceRelay";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { scoreTalker, type TalkerScore } from "./score";
import type { TalkerCase, TalkerTurn } from "./talkerCases";

export type TalkerReport = TalkerTurn &
  TalkerScore & {
    id: string;
    heldOut: boolean;
    /** From the owner's words to the first tool or word. */
    firstActionMs?: number;
    totalMs: number;
    usage?: unknown;
  };

const TURN_LIMIT_MS = 45_000;

/** What a session of the product knows at this point of the call, worded by the product. */
export function talkerInstructions(test: TalkerCase): string {
  const work = new TalkerWork({
    now: Date.now,
    newTaskId: () => "task-1",
    // The request stays open: this voice only has to know that it runs.
    send: () => new Promise(() => {}),
    steer: async () => true,
    stop: async () => true,
    failure: () => ({ status: "failed", text: "" }),
    ready: () => {},
  });
  if (test.running) void work.ask(test.running).catch(() => {});
  const recap = [relayRecap(test.history ?? []), work.recap()].filter(Boolean).join("\n\n");
  work.dispose();
  const base = `${voiceRelayInstructions("en")}\nWhen a tool fails, explain its error and any recovery step in plain language. Never speak the diagnostic code.`;
  return recap ? `${base}\n\n${recap}` : base;
}

type Event = Record<string, any>;
/** One turn with the real voice model: the words go in as text, no tool is carried out. */
export async function runTalkerCase(
  test: TalkerCase,
  provider: RealtimeProvider,
): Promise<TalkerReport> {
  const turn: TalkerTurn = { calls: [], speech: "" };
  let started = monotonicNow();
  let firstActionMs: number | undefined;
  let usage: unknown;
  try {
    const secret = await createRealtimeSecret(provider);
    const socket = new WebSocket(
      secret.url,
      provider === "openai"
        ? ["realtime", `openai-insecure-api-key.${secret.value}`]
        : [`xai-client-secret.${secret.value}`],
    );
    const send = (event: object) => socket.send(JSON.stringify(event));
    const called = new Set<string>();
    const call = (item: Event) => {
      if (called.has(item.call_id)) return;
      called.add(item.call_id);
      firstActionMs ??= Math.round(elapsedSince(started));
      let input: unknown;
      try {
        input = JSON.parse(item.arguments || "{}");
      } catch {
        input = item.arguments;
      }
      turn.calls.push({ name: item.name, input });
    };
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the turn took too long")), TURN_LIMIT_MS);
      const end = (error?: Error) => {
        clearTimeout(timer);
        socket.close();
        if (error) reject(error);
        else resolve();
      };
      socket.on("error", () => end(new Error("the provider could not be reached")));
      socket.on("close", () => end(new Error("the provider closed the call")));
      socket.on("open", () =>
        send({
          type: "session.update",
          session: realtimeSessionPayload({
            provider,
            model: secret.model,
            language: "en",
            instructions: talkerInstructions(test),
            tools: [...TALKER_TOOLS],
          }),
        }),
      );
      let asked = false;
      socket.on("message", (data) => {
        const event = JSON.parse(String(data)) as Event;
        if (event.type === "error")
          // Provider messages can quote the request, so only the code leaves this function.
          end(new Error(`the provider refused: ${event.error?.code ?? event.error?.type}`));
        else if (event.type === "session.updated" && !asked) {
          asked = true;
          started = monotonicNow();
          send({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: test.say }],
            },
          });
          send({ type: "response.create" });
        } else if (/^response\.(?:output_)?audio_transcript\.delta$/.test(event.type)) {
          firstActionMs ??= Math.round(elapsedSince(started));
          turn.speech += event.delta;
        } else if (event.type === "response.function_call_arguments.done" && event.name)
          call(event);
        else if (event.type === "response.done") {
          for (const item of event.response?.output ?? [])
            if (item.type === "function_call") call(item);
          usage = event.response?.usage;
          const status = event.response?.status;
          end(status && status !== "completed" ? new Error(`the reply is ${status}`) : undefined);
        }
      });
    });
  } catch (error) {
    turn.error = error instanceof Error ? error.message : "The turn failed.";
  }
  return {
    id: test.id,
    heldOut: !!test.heldOut,
    ...turn,
    ...scoreTalker(test, turn),
    ...(firstActionMs === undefined ? {} : { firstActionMs }),
    totalMs: Math.round(elapsedSince(started)),
    ...(usage === undefined ? {} : { usage }),
  };
}
