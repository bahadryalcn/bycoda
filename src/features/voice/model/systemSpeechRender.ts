import { invoke, isTauri } from "@tauri-apps/api/core";
import { IS_WIN } from "../../../platform/tauri/platform";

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
