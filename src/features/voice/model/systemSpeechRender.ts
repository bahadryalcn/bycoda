import { invoke, isTauri } from "@tauri-apps/api/core";
import { IS_WIN } from "../../../platform/tauri/platform";
import { briefingChunks } from "./briefingChunks";
import { voiceEngineMessage } from "./voiceEngineMessages";
import { routeVoiceOutput } from "./voiceOutputDevice";
import { voiceRuntimeDeadline } from "./voiceRuntimeDeadline";

/** The longest text that `voice_system_speech` renders at once. */
const RENDER_LIMIT = 2_000;

/**
 * `speechSynthesis` reports nothing when its output fails and cannot be moved to another device.
 * The Windows desktop app renders the same installed voice to WAV instead, so every reply, also
 * one on the system default, plays through the routed output that follows device changes.
 */
export function shouldRenderSystemSpeech(): boolean {
  return isTauri() && IS_WIN;
}

/** WAV bytes of `text` in an installed voice for `language` (two-letter code). */
export function renderSystemSpeech(text: string, language: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("voice_system_speech", {
    text,
    language: /^[a-z]{2}$/.test(language) ? language : "",
  });
}

/**
 * Plays rendered system speech on the routed output, outside a voice engine. Resolves when it
 * starts; `ended` settles when it ended, was aborted or could no longer be heard. Undefined when
 * the text cannot be rendered, was aborted or may not start any more: nothing was played then.
 */
export async function playRenderedSpeech(
  text: string,
  language: string,
  options: {
    signal: AbortSignal;
    /** One of `VOICE_OUTPUT_NOTICES`, or empty once the chosen speaker plays. */
    notice: (message: string) => void;
    /** Asked last, right before the sound. */
    mayStart?: () => boolean;
  },
): Promise<{ ended: Promise<void> } | undefined> {
  const { signal, notice, mayStart = () => true } = options;
  const parts: ArrayBuffer[] = [];
  try {
    for (const part of briefingChunks(text, RENDER_LIMIT)) {
      if (signal.aborted) return undefined;
      if (part.trim())
        parts.push(
          await voiceRuntimeDeadline(() => renderSystemSpeech(part, language), signal, 20_000),
        );
    }
  } catch {
    return undefined;
  }
  if (signal.aborted || !parts.length) return undefined;
  const context = new AudioContext();
  let finish: () => void = () => {};
  let fail: (cause: unknown) => void = () => {};
  const ended = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  }).finally(() => {
    signal.removeEventListener("abort", finish);
    void context.close().catch(() => {});
  });
  void ended.catch(() => {}); // The caller may only need to know that it started.
  signal.addEventListener("abort", finish, { once: true });
  try {
    routeVoiceOutput(context, {
      notice,
      problem: (message) => fail(new Error(voiceEngineMessage(message))),
    });
    await voiceRuntimeDeadline(() => context.resume(), signal, 12_000);
    const buffers: AudioBuffer[] = [];
    for (const part of parts) buffers.push(await context.decodeAudioData(part));
    if (signal.aborted || !mayStart()) {
      finish();
      return undefined;
    }
    let at = context.currentTime + 0.05;
    for (const [index, buffer] of buffers.entries()) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      if (index === buffers.length - 1) source.onended = finish;
      source.start(at);
      at += buffer.duration;
    }
    return { ended };
  } catch (cause) {
    fail(cause);
    if (signal.aborted) return undefined;
    throw cause;
  }
}
