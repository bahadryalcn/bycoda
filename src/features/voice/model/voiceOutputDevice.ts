import { loadVoiceSettings, subscribeVoiceSettings } from "./voiceSettings";

type SinkContext = AudioContext & {
  setSinkId?: (sinkId: string | { type: "none" }) => Promise<void>;
};

/** Replies are heard, but not on the chosen speaker. `voiceEngineMessage` translates these texts. */
export const VOICE_OUTPUT_NOTICES = {
  selected: "The selected speaker could not be opened. Replies play on the system default.",
  unsupported: "This system cannot switch speakers. Replies play on the system default.",
} as const;

/** Replies cannot be heard. */
export const VOICE_OUTPUT_PROBLEMS = {
  default: "The system default speaker could not be opened. Check it, then start voice again.",
  suspended: "Voice playback is suspended. Start voice again.",
} as const;

export type VoiceOutputReports = {
  /** One of `VOICE_OUTPUT_PROBLEMS`. */
  problem: (message: string) => void;
  /** One of `VOICE_OUTPUT_NOTICES`, or empty once the chosen speaker plays. */
  notice: (message: string) => void;
};

/** How long a stopped audio clock may take to run again before the owner is told. */
export const VOICE_OUTPUT_RESUME_MS = 3_000;

/** The outputs that exist now. Unknown (undefined) before microphone access reveals their ids. */
async function readOutputs() {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => undefined);
  const outputs = (devices ?? []).filter(
    (device) => device.kind === "audiooutput" && device.deviceId,
  );
  const current = outputs.find((device) => device.deviceId === "default");
  return {
    ids: outputs.length ? new Set(outputs.map((device) => device.deviceId)) : undefined,
    /** Which device the system default stands for, where the platform tells. */
    systemDefault: current && `${current.groupId}\n${current.label}`,
  };
}

/**
 * Plays an output context on the saved audio output device until the context closes.
 *
 * - "System default" follows the system: when another device becomes the default, the stream is
 *   opened again, because a running stream can stay on the device it started with.
 * - A chosen device that disappears falls back to the system default and is used again as soon as
 *   it returns.
 * - An audio clock that the system stopped is started again.
 *
 * `reports` hears what none of this could solve, once until it is solved.
 */
export function routeVoiceOutput(context: AudioContext, reports: VoiceOutputReports): void {
  const sink = context as SinkContext;
  // A new context already plays on the system default.
  let applied: string | undefined = "";
  let systemDefault: string | undefined;
  let reported: string | undefined;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  let started = context.state === "running";
  const closed = () => context.state === "closed";
  const report = (kind: keyof VoiceOutputReports, message: string) => {
    if (closed() || reported === message) return;
    reported = message;
    reports[kind](message);
  };

  const apply = async (devicesChanged: boolean) => {
    const outputs = await readOutputs();
    if (closed()) return;
    const saved = loadVoiceSettings().speakerOutputId ?? "";
    if (typeof sink.setSinkId !== "function") {
      if (saved) report("notice", VOICE_OUTPUT_NOTICES.unsupported);
      return;
    }
    // A missing device is already marked unavailable in the speaker lists.
    const target = saved && outputs.ids && !outputs.ids.has(saved) ? "" : saved;
    const defaultMoved =
      devicesChanged && (!outputs.systemDefault || outputs.systemDefault !== systemDefault);
    systemDefault = outputs.systemDefault;
    if (target === applied && (target || !defaultMoved)) return;
    try {
      // Setting the same id again does nothing, so the stream is dropped first.
      if (applied === target) await sink.setSinkId({ type: "none" });
      await sink.setSinkId(target);
      applied = target;
      reported = undefined;
      if (target && !closed()) reports.notice("");
    } catch {
      applied = undefined;
      try {
        await sink.setSinkId("");
        applied = "";
        if (target) report("notice", VOICE_OUTPUT_NOTICES.selected);
      } catch {
        report("problem", VOICE_OUTPUT_PROBLEMS.default);
      }
    }
  };
  // One change at a time: a slow failure must never undo a newer choice.
  let queue = Promise.resolve();
  const schedule = (devicesChanged: boolean) => {
    queue = queue
      .then(() => (closed() ? undefined : apply(devicesChanged)))
      .catch(() => report("problem", VOICE_OUTPUT_PROBLEMS.default));
  };
  const onSettings = () => schedule(false);
  const onDevices = () => schedule(true);

  const onState = () => {
    if (closed()) {
      clearTimeout(resumeTimer);
      unsubscribe();
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDevices);
      return;
    }
    if (context.state === "running") {
      started = true;
      clearTimeout(resumeTimer);
      resumeTimer = undefined;
      // The next stop is a new problem.
      if (reported === VOICE_OUTPUT_PROBLEMS.suspended) reported = undefined;
      return;
    }
    // Before the first start the caller resumes the context under its own deadline.
    if (!started || resumeTimer !== undefined) return;
    resumeTimer = setTimeout(() => {
      resumeTimer = undefined;
      if (context.state !== "running") report("problem", VOICE_OUTPUT_PROBLEMS.suspended);
    }, VOICE_OUTPUT_RESUME_MS);
    // The timer above reports a resume that never takes effect.
    void context.resume().catch(() => {});
  };

  const unsubscribe = subscribeVoiceSettings(onSettings);
  navigator.mediaDevices?.addEventListener?.("devicechange", onDevices);
  context.addEventListener("statechange", onState);
  schedule(false);
}

export type VoiceOutput = { gain: GainNode; meter: AnalyserNode };

/** The speaker end of a voice engine: its volume, then a meter of what is really played. */
export function openVoiceOutput(
  context: AudioContext,
  muted: boolean,
  reports: VoiceOutputReports,
): VoiceOutput {
  routeVoiceOutput(context, reports);
  const gain = context.createGain();
  gain.gain.value = muted ? 0 : 1;
  const meter = context.createAnalyser();
  meter.fftSize = 512;
  gain.connect(context.destination);
  // Beside the speaker path, not in it, so the meter can never silence a reply.
  gain.connect(meter);
  return { gain, meter };
}

let samples = new Float32Array(512);
/** Loudness (RMS, 0 to 1) of what plays now. It is measured on request and costs nothing between. */
export function readVoiceOutputLevel(meter: AnalyserNode | undefined): number {
  if (!meter || meter.context.state !== "running") return 0;
  if (samples.length !== meter.fftSize) samples = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(samples);
  let squares = 0;
  for (const sample of samples) squares += sample * sample;
  return Math.min(1, Math.sqrt(squares / samples.length));
}
