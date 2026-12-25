import type { ClipSpeech } from "../../../src/features/social/model/publishingKit";
import type { VoiceCloudCredentials } from "../../voice/voice-cloud-credentials";
import {
  cloudDictationCredential,
  transcribeCloudDictation,
} from "../../voice/voice-cloud-dictation";
import type { LocalVoiceService } from "../../voice/voice-local";
import type { VoiceSetupService } from "../../voice/voice-setup";
import type { ClipTranscriber } from "./clip-audio";
import type { ClipRuntime } from "./clip-runtime";

const BUSY_WAIT_MS = 500;
const MAX_BUSY_WAITS = 120;
/** Failures that end with a new connection: voice was closed or its settings changed meanwhile. */
const RECONNECT = /expired|disconnected/i;

export type ClipVoice = {
  localVoice: Pick<LocalVoiceService, "start" | "transcribe" | "release">;
  voiceSetup: Pick<VoiceSetupService, "status" | "models">;
  voiceCloud: Pick<VoiceCloudCredentials, "get">;
};

/**
 * The speech engines dictation already uses. The local one keeps the sound on this computer; a
 * cloud one is opened only for a request that names it, which the owner's app does only when it is
 * their dictation engine.
 */
export function clipSpeechEngines(voice: () => ClipVoice): ClipRuntime["openSpeech"] {
  return (speech, language) =>
    speech.engine === "local"
      ? localTranscriber(voice(), speech.config, language)
      : cloudTranscriber(voice(), speech, language);
}

function localTranscriber(
  { localVoice, voiceSetup }: ClipVoice,
  config: Record<string, unknown> | undefined,
  language: string | undefined,
): ClipTranscriber {
  let lease: string | undefined;
  let closed = false;
  const connect = async () => {
    if (voiceSetup.models.status().state === "working")
      throw new Error("A voice model action is running. Try again when it is done.");
    if (voiceSetup.status().state === "installing")
      throw new Error("Voice setup is still running. Try again when it is done.");
    // Joining a loaded recognizer never interrupts the owner's own dictation or voice call.
    const started = await localVoice.start(config ?? { natural: false }, true, {
      joinLoaded: true,
    });
    if (closed) {
      localVoice.release(started.lease);
      throw new Error("Speech recognition was closed.");
    }
    return started.lease;
  };
  return {
    // The recognizer works on one request at a time; a second place stays free for dictation.
    parallel: 1,
    transcribe: async (pcm, signal) => {
      for (let waits = 0; ; waits++) {
        signal.throwIfAborted();
        lease ??= await connect();
        try {
          const result = await localVoice.transcribe(
            lease,
            pcm.toString("base64"),
            language,
            undefined,
            language,
          );
          return "text" in result ? result.text : "";
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (RECONNECT.test(message)) lease = undefined;
          if (!/busy/i.test(message) || waits >= MAX_BUSY_WAITS) throw error;
          await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
        }
      }
    },
    close: () => {
      closed = true;
      if (lease) localVoice.release(lease);
      lease = undefined;
    },
  };
}

function cloudTranscriber(
  { voiceCloud }: ClipVoice,
  speech: Exclude<ClipSpeech, { engine: "local" }>,
  language: string | undefined,
): ClipTranscriber {
  const credential = cloudDictationCredential(() => voiceCloud.get("openrouter"));
  return {
    parallel: 3,
    transcribe: async (pcm) =>
      (
        await transcribeCloudDictation(
          speech.engine,
          pcm.toString("base64"),
          language,
          { credential },
          speech.model,
        )
      ).text,
    close: () => undefined,
  };
}
