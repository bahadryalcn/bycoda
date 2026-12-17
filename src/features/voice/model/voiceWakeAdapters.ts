import captureUrl from "./voiceCapture.js?url&no-inline";
import { VAD_TUNING } from "../../../shared/model/voice-realtime/voiceVad";
import { t } from "../../../shared/i18n";
import { localVoiceBackend, type VoiceRuntimeConfig } from "./localVoiceClient";
import { openMicrophone, silenceCaptureAudioOutput, stopMicrophone } from "./microphoneAccess";
import { withTimeout } from "../../../shared/lib/withTimeout";
import type { WakeCapture, WakeDeps } from "./voiceWakeListener";

const noop = () => {};

/** Microphone through the same capture worklet as dictation; closing releases every track. */
async function openWakeCapture(
  onFrame: (frame: Int16Array) => void,
  signal: AbortSignal,
  microphoneId?: string,
): Promise<WakeCapture> {
  if (!navigator.mediaDevices?.getUserMedia)
    throw new Error(t("Microphone access requires the desktop app or a secure browser context."));
  const stream = await openMicrophone(
    {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(microphoneId ? { deviceId: { exact: microphoneId } } : {}),
      },
      video: false,
    },
    { signal, wake: true },
  );
  let audio: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    stopMicrophone(stream);
    if (node) node.port.onmessage = null;
    source?.disconnect();
    node?.disconnect();
    if (audio && audio.state !== "closed") void audio.close().catch(noop);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    audio = new AudioContext({ sampleRate: 16000 });
    void silenceCaptureAudioOutput(audio);
    await withTimeout(audio.resume(), 5_000, "Wake microphone");
    signal.throwIfAborted();
    await withTimeout(audio.audioWorklet.addModule(captureUrl), 5_000, "Wake capture worklet");
    signal.throwIfAborted();
    source = audio.createMediaStreamSource(stream);
    node = new AudioWorkletNode(audio, "bycoda-voice-capture", {
      // Ten 64 ms frames cover the VAD's 600 ms end silence at 16 kHz.
      processorOptions: { wakeQuietPeak: audio.sampleRate === 16000 ? VAD_TUNING.minRms : 0 },
    });
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | ArrayBuffer[]>) => {
      if (Array.isArray(data)) {
        for (const buffer of data) onFrame(new Int16Array(buffer));
      } else onFrame(new Int16Array(data));
    };
    source.connect(node);
    node.connect(audio.destination);
    signal.removeEventListener("abort", close);
    return { rate: audio.sampleRate, close };
  } catch (cause) {
    close();
    throw cause;
  }
}

/**
 * Wake listener inputs on this computer only: the microphone and the shared recognition-only
 * Whisper lease (the same call dictation uses). Cloud transcription is never reachable here.
 */
export function localWakeDeps(options: {
  config: VoiceRuntimeConfig;
  phrase?: string;
  language?: string;
  languageLock?: string;
  microphoneId?: string;
}): WakeDeps {
  let lease: Promise<string> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let inFlight = 0;
  let closed = false;
  const drop = () => {
    clearTimeout(idle);
    clearInterval(heartbeat);
    heartbeat = undefined;
    const pending = lease;
    lease = undefined;
    void pending?.then((id) => localVoiceBackend.release(id)).catch(noop);
  };
  return {
    openCapture: (onFrame, signal) => openWakeCapture(onFrame, signal, options.microphoneId),
    recognize: async (pcm) => {
      clearTimeout(idle);
      closed = false;
      lease ??= localVoiceBackend
        .start(
          options.phrase ? { ...options.config, wakePhrase: options.phrase } : options.config,
          true,
        )
        .then(({ lease: id }) => {
          if (closed || lease !== pending) {
            return id;
          }
          heartbeat ??= setInterval(() => {
            void localVoiceBackend.keepAlive(id).catch(() => {
              // A Host restart can invalidate this lease. Reacquire on the next burst.
              if (lease === pending) drop();
            });
          }, 30_000);
          return id;
        });
      const pending = lease;
      inFlight++;
      try {
        const id = await pending;
        if (closed || lease !== pending) throw new Error("Wake listening stopped.");
        return (await localVoiceBackend.transcribe(id, pcm, options.language, options.languageLock))
          .text;
      } catch (cause) {
        if (lease === pending) drop();
        throw cause;
      } finally {
        // Listening for a new burst needs only the audio detector. Return the
        // lease so the Host can reuse its warm model or unload it after silence.
        if (--inFlight === 0 && heartbeat !== undefined && !closed) idle = setTimeout(drop, 60_000);
      }
    },
    closeRecognizer: () => {
      closed = true;
      drop();
    },
  };
}
