import { invoke, isTauri } from "@tauri-apps/api/core";
import { IS_WIN } from "../../../platform/tauri/platform";
import { briefingChunks } from "./briefingChunks";
import { voiceEngineMessage } from "./voiceEngineMessages";
import { VoiceOutput } from "./voiceOutputDevice";
import { voiceRuntimeDeadline } from "./voiceRuntimeDeadline";

/** The longest text that `voice_system_speech` renders at once. */
const RENDER_LIMIT = 2_000;
const RENDER_MS = 20_000;

/**
 * `speechSynthesis` reports nothing when its output fails and cannot be moved to another device.
 * The Windows desktop app renders the same installed voice to WAV instead, so every reply, also
 * one on the system default, plays through the routed output that follows device changes.
 */
export function shouldRenderSystemSpeech(): boolean {
  return isTauri() && IS_WIN;
}

/** WAV bytes of `text` in an installed voice for `language` (two-letter code). */
export function renderSystemSpeech(
  text: string,
  language: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  return voiceRuntimeDeadline(
    () =>
      invoke<ArrayBuffer>("voice_system_speech", {
        text,
        language: /^[a-z]{2}$/.test(language) ? language : "",
      }),
    signal,
    RENDER_MS,
  );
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
    /** See `VoiceOutputReports`. */
    notice: (message: string, choice: string) => void;
    /** Asked last, right before the sound, also when it continues on a replaced output. */
    mayStart?: () => boolean;
  },
): Promise<{ ended: Promise<void> } | undefined> {
  const { signal, notice, mayStart = () => true } = options;
  const parts: ArrayBuffer[] = [];
  try {
    for (const part of briefingChunks(text, RENDER_LIMIT)) {
      if (signal.aborted) return undefined;
      if (part.trim()) parts.push(await renderSystemSpeech(part, language, signal));
    }
  } catch {
    return undefined;
  }
  if (signal.aborted || !parts.length) return undefined;
  let finish: () => void = () => {};
  let fail: (cause: unknown) => void = () => {};
  const ended = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  }).finally(() => {
    signal.removeEventListener("abort", finish);
    halt();
    void output.close().catch(() => {});
  });
  void ended.catch(() => {}); // The caller may only need to know that it started.
  signal.addEventListener("abort", finish, { once: true });
  const buffers: AudioBuffer[] = [];
  let sources: AudioBufferSourceNode[] = [];
  /** Seconds of all parts that were played on replaced outputs. */
  let position = 0;
  /** When the sound starts on the current output's clock, once it is scheduled. */
  let startedAt: number | undefined;
  let playing = false;
  let restarts = 0;
  let problem: Error | undefined;
  /** Stops the sound and keeps its position. */
  const halt = () => {
    for (const source of sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    sources = [];
    if (startedAt !== undefined) position += Math.max(0, output.context.currentTime - startedAt);
    startedAt = undefined;
  };
  /** Plays from the position to the end. */
  const play = () => {
    const { context, gain } = output;
    let at = context.currentTime + 0.05;
    let skip = position;
    startedAt = at;
    for (const buffer of buffers) {
      if (skip >= buffer.duration) {
        skip -= buffer.duration;
        continue;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(at, skip);
      at += buffer.duration - skip;
      skip = 0;
      sources.push(source);
    }
    const last = sources[sources.length - 1];
    if (last) last.onended = () => finish();
    else finish();
  };
  const output = new VoiceOutput(false, {
    notice,
    problem: (message) => {
      problem = new Error(voiceEngineMessage(message));
      fail(problem);
    },
    replaced: () => {
      if (!playing) return;
      halt();
      if (!mayStart()) return finish();
      const restart = ++restarts;
      void output.start(signal).then(() => {
        // Another replacement during the wait has its own restart.
        if (restart !== restarts || signal.aborted || problem) return;
        if (mayStart()) play();
        else finish();
      }, fail);
    },
  });
  try {
    for (const part of parts) buffers.push(await output.context.decodeAudioData(part));
    await output.start(signal);
    if (problem) throw problem;
    if (signal.aborted || !mayStart()) {
      finish();
      return undefined;
    }
    playing = true;
    play();
    return { ended };
  } catch (cause) {
    fail(cause);
    if (signal.aborted) return undefined;
    throw cause;
  }
}
