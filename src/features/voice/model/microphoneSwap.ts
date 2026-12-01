import { withTimeout } from "../../../shared/lib/withTimeout";
import { openMicrophone, stopMicrophone } from "./microphoneAccess";

/** The capture constraints every voice conversation opens its microphone with. */
export function voiceMicrophoneConstraints(deviceId?: string): MediaStreamConstraints {
  return {
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
    video: false,
  };
}

/** How long one microphone may take to open during a call. */
export const MICROPHONE_SWAP_MS = 15_000;

/**
 * Opens a microphone for a voice conversation. Each attempt has its own signal: one that `wait`
 * gives up releases bycoda's microphone lock for the next attempt, and its late microphone is
 * stopped.
 */
export async function openVoiceMicrophone(
  deviceId: string | undefined,
  lifetime: AbortSignal,
  wait: (opening: Promise<MediaStream>) => Promise<MediaStream> = (opening) =>
    withTimeout(opening, MICROPHONE_SWAP_MS, "Microphone"),
): Promise<MediaStream> {
  const attempt = new AbortController();
  const end = () => attempt.abort(lifetime.reason);
  if (lifetime.aborted) end();
  lifetime.addEventListener("abort", end, { once: true });
  const opening = openMicrophone(voiceMicrophoneConstraints(deviceId), { signal: attempt.signal });
  try {
    return await wait(opening);
  } catch (cause) {
    attempt.abort();
    void opening.then(stopMicrophone, () => undefined);
    throw cause;
  } finally {
    lifetime.removeEventListener("abort", end);
  }
}

/** The owner's choice failed, so the call goes on with another microphone. `voiceEngineMessage` translates it. */
export const MICROPHONE_KEPT_NOTICE =
  "The selected microphone could not be opened. Voice still uses the previous one.";

export type SwappedMicrophone = {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  /** The device actually open: the requested one, or the previous one after a failure. */
  deviceId?: string;
};

/**
 * Moves a live capture to another microphone and keeps its audio graph, so the conversation
 * continues. Microphone ownership is exclusive, so the old stream closes before the new one
 * opens. When the new device fails, the previous one is reopened; only when both fail does
 * this reject.
 */
export async function swapMicrophone(options: {
  context: AudioContext;
  capture: AudioNode;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  deviceId?: string;
  previousDeviceId?: string;
  muted: () => boolean;
  signal: AbortSignal;
  onEnded?: () => void;
}): Promise<SwappedMicrophone> {
  options.source.disconnect();
  for (const track of options.stream.getAudioTracks()) track.onended = null;
  stopMicrophone(options.stream);
  let deviceId = options.deviceId;
  let stream: MediaStream;
  try {
    stream = await openVoiceMicrophone(deviceId, options.signal);
  } catch (cause) {
    if (options.signal.aborted || deviceId === options.previousDeviceId) throw cause;
    deviceId = options.previousDeviceId;
    stream = await openVoiceMicrophone(deviceId, options.signal);
  }
  for (const track of stream.getAudioTracks()) {
    track.enabled = !options.muted();
    if (options.onEnded) track.onended = options.onEnded;
  }
  const source = options.context.createMediaStreamSource(stream);
  source.connect(options.capture);
  return { stream, source, deviceId };
}
