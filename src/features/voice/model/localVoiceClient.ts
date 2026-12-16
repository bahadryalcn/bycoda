import { hostToolRequest } from "../../connections/public/hostFeatureClient";
import { nativeConnectionFailureCode } from "../../connections/model/remoteFailure";
import type { CloudDictationProvider } from "./dictationModels";
import type { VoiceSettings } from "./voiceSettings";
export type { CloudDictationProvider } from "./dictationModels";

export type LocalVoiceTranscript = { text: string; language: string; inferenceMs: number };
/** `turn`: the recognizer can judge from a pause whether the sentence is finished. */
export type LocalVoiceInfo = {
  lease: string;
  model: string;
  device: string;
  turn?: boolean;
  detectOnly?: boolean;
};
export type VoiceRuntimeConfig = {
  dictationLanguage?: VoiceSettings["dictationLanguage"];
  dictationSilenceFilter?: boolean;
  idleUnloadMinutes?: number;
  whisperExact?: boolean;
  python?: string;
  whisperPath?: string;
  ttsPath?: string;
  natural?: boolean;
  /** Natural voice model; omitted means Supertonic 3. */
  engine?: VoiceEngine;
  /** ElevenLabs voice ID (engine "elevenlabs" only). */
  voiceId?: string;
  device?: VoiceDevice;
};
export type VoiceEngine = "supertonic" | "voxcpm2" | "elevenlabs";
/** Where speech models run; "auto" uses a supported NVIDIA GPU when available. */
export type VoiceDevice = "auto" | "gpu" | "cpu";
export type VoiceRuntimeStatus = {
  python?: string;
  whisperPath?: string;
  ttsPath?: string;
  missing: string[];
  ready: boolean;
  gpu?: string;
  accelerated?: boolean;
};
export type VoiceChunk = { audio?: string; sampleRate?: number; done?: boolean; error?: string };
export type VoiceSetupStatus = {
  state: "idle" | "installing" | "ready" | "error";
  stage?: "environment" | "packages" | "gpu" | "models" | "checking";
  requestedConfig?: VoiceRuntimeConfig;
  config?: VoiceRuntimeConfig;
  error?: "python_missing" | "install_failed";
  detail?: string;
};

export type VoiceCloudProvider = "elevenlabs" | "openrouter";
export type VoiceCloudStatus = Record<VoiceCloudProvider, boolean>;
function cloudRequest<T>(method: string, params: Record<string, unknown> = {}) {
  // Keys stay on this desktop's Host, like microphone processing.
  return hostToolRequest<T>("", "voice.cloud.v1", method, params, { kind: "local" });
}
function request<T>(method: string, params: Record<string, unknown> = {}) {
  // Microphone processing stays on this desktop even when the active project is remote.
  return hostToolRequest<T>("", "voice.local.v1", method, params, { kind: "local" });
}

const HEARTBEAT_RETRY_DELAY_MS = 500;
const heartbeats = new Map<string, Promise<{ ready: boolean }>>();

function keepAlive(lease: string): Promise<{ ready: boolean }> {
  const pending = heartbeats.get(lease);
  if (pending) return pending;

  const send = () => request<{ ready: boolean }>("voice.local.keepAlive", { lease });
  const heartbeat: Promise<{ ready: boolean }> = send()
    .catch(async (error: unknown) => {
      if (nativeConnectionFailureCode(error) !== "RPC_WS_OVERLOAD") throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, HEARTBEAT_RETRY_DELAY_MS));
      if (heartbeats.get(lease) !== heartbeat) throw error;
      return send();
    })
    .finally(() => {
      if (heartbeats.get(lease) === heartbeat) heartbeats.delete(lease);
    });
  heartbeats.set(lease, heartbeat);
  return heartbeat;
}

export const localVoiceBackend = {
  setup: (config: VoiceRuntimeConfig) =>
    hostToolRequest<VoiceSetupStatus>(
      "",
      "voice.local.setup.v1",
      "voice.local.setup",
      { config },
      { kind: "local" },
    ),
  setupStatus: () =>
    hostToolRequest<VoiceSetupStatus>(
      "",
      "voice.local.setup.v1",
      "voice.local.setupStatus",
      {},
      { kind: "local" },
    ),
  /** `recognitionOnly` shares the recognizer without loading natural speech (dictation). */
  start: (config?: VoiceRuntimeConfig & { wakePhrase?: string }, recognitionOnly = false) =>
    request<LocalVoiceInfo>("voice.local.start", {
      ...(config ? { config } : {}),
      ...(recognitionOnly ? { recognitionOnly } : {}),
    }),
  inspect: (config: VoiceRuntimeConfig) =>
    request<VoiceRuntimeStatus>("voice.local.inspect", { config }),
  /** `language` picks the pronunciation for multilingual voices. */
  speak: (lease: string, text: string, language?: string) =>
    request<{ id: string }>("voice.local.speak", {
      lease,
      text,
      ...(language ? { language } : {}),
    }),
  speechNext: (lease: string, id: string) =>
    request<VoiceChunk>("voice.local.speechNext", { lease, id }),
  speechCancel: (lease: string, id: string) => request("voice.local.speechCancel", { lease, id }),
  transcribe: (lease: string, audio: string, language?: string, languageLock?: string) =>
    request<LocalVoiceTranscript>("voice.local.transcribe", {
      lease,
      audio,
      ...(language ? { language } : {}),
      ...(languageLock ? { languageLock } : {}),
    }),
  detectTurn: (lease: string, audio: string) =>
    request<{ complete: boolean }>("voice.local.transcribe", { lease, audio, endpoint: "detect" }),
  /** At a pause: text only when the sentence sounds finished, else `complete: false`. */
  endpoint: (lease: string, audio: string, language?: string, languageLock?: string) =>
    request<LocalVoiceTranscript | { complete: false }>("voice.local.transcribe", {
      lease,
      audio,
      ...(language ? { language } : {}),
      endpoint: true,
      ...(languageLock ? { languageLock } : {}),
    }),
  /** Whether a cloud voice key is stored on this computer's Host; never the key itself. */
  cloudStatus: () =>
    cloudRequest<VoiceCloudStatus & { xai?: boolean; openai?: boolean }>("voice.cloud.status"),
  transcriptionModels: () => cloudRequest<{ id: string; label: string }[]>("voice.cloud.models"),
  /** Verifies and stores a key in the Host's encrypted vault; `null` removes it. */
  setCloudKey: (provider: VoiceCloudProvider, key: string | null) =>
    cloudRequest<VoiceCloudStatus>("voice.cloud.setKey", { provider, key }),
  /** One dictation phrase through the Host's cloud speech-to-text; keys stay on the Host. */
  cloudTranscribe: (
    provider: CloudDictationProvider,
    audio: string,
    language?: string,
    model?: string,
  ) =>
    cloudRequest<{ text: string; language?: string }>("voice.cloud.transcribe", {
      provider,
      audio,
      ...(language ? { language } : {}),
      ...(model ? { model } : {}),
    }),
  processDictation: (input: {
    runId: string;
    text: string;
    model?: string;
    instructions?: string;
    correctionCue?: string;
    translateToEnglish?: boolean;
  }) => cloudRequest<{ text: string }>("voice.dictation.process", input),
  suggestDictationSettings: (runId: string, settingsLanguage: string, model: string) =>
    cloudRequest<{ text: string }>("voice.dictation.process", {
      runId,
      text: "",
      settingsLanguage,
      model,
    }),
  cancelDictationCleanup: (runId: string) => cloudRequest("voice.dictation.cancel", { runId }),
  keepAlive,
  release: (lease: string) => {
    // Closing invalidates any delayed heartbeat even when the release RPC fails.
    heartbeats.delete(lease);
    return request("voice.local.release", { lease });
  },
};
