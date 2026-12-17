import { TimeoutError, withTimeout } from "../../../shared/lib/withTimeout";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { loadVoiceSettings, subscribeVoiceSettings } from "./voiceSettings";
import { voiceRuntimeDeadline } from "./voiceRuntimeDeadline";

type SinkContext = AudioContext & {
  setSinkId?: (sinkId: string | { type: "none" }) => Promise<void>;
};

/** Replies are heard, but not on the chosen speaker. `voiceEngineMessage` translates these texts. */
export const VOICE_OUTPUT_NOTICES = {
  selected: "The selected speaker could not be opened. Replies play on the system default.",
  unsupported: "This system cannot switch speakers. Replies play on the system default.",
  restarted: "The speaker had a problem. Audio was restarted on the system default.",
} as const;

/** Replies cannot be heard. */
export const VOICE_OUTPUT_PROBLEMS = {
  default: "The system default speaker could not be opened. Check it, then start voice again.",
  suspended: "Voice playback is suspended. Start voice again.",
} as const;

export type VoiceOutputReports = {
  /** One of `VOICE_OUTPUT_PROBLEMS`. */
  problem: (message: string) => void;
  /**
   * One of `VOICE_OUTPUT_NOTICES`, or empty once the last one is no longer true. `choice` is the
   * speaker it is about; the system default is empty.
   */
  notice: (message: string, choice: string) => void;
};

type VoiceOutputRouteReports = VoiceOutputReports & {
  /**
   * The context can no longer be trusted to play: a switch never settled, or it has no speaker.
   * It is not routed any more and must be replaced. `notice` is true once the replacement works;
   * it is missing when the owner chose another speaker than `choice` meanwhile.
   */
  stuck: (choice: string, notice?: string) => void;
};

/** How long one change of the speaker may take in all, with its fallback. */
export const VOICE_OUTPUT_SWITCH_MS = 4_000;
const READ_OUTPUTS_MS = 1_000;
/** How long a new output may take to start. */
const START_MS = 12_000;
/** How long a stopped audio clock may take to run again before the owner is told. */
// A switch can stop the clock, so this is longer than a switch may take.
export const VOICE_OUTPUT_RESUME_MS = 5_000;

const chosenOutput = () => loadVoiceSettings().speakerOutputId ?? "";

/** The outputs that exist now. Unknown (undefined) before microphone access reveals their ids. */
async function readOutputs() {
  const reading = navigator.mediaDevices?.enumerateDevices?.();
  const devices =
    reading &&
    (await withTimeout(reading, READ_OUTPUTS_MS, "Audio outputs").catch(() => undefined));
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
 * Plays an output context on the saved audio output device until it is stopped or closes.
 *
 * - "System default" follows the system: when another device becomes the default, the stream is
 *   opened again, because a running stream can stay on the device it started with.
 * - A chosen device that disappears falls back to the system default and is used again as soon as
 *   it returns.
 * - An audio clock that the system stopped is started again.
 * - A switch that does not settle in time makes the context `stuck`. Its late result cannot
 *   change anything, because the context is replaced and closed.
 *
 * `reports` hears what none of this could solve, once until it is solved. `previous` has the
 * choice that got the previous context stuck, which is not tried again until the choice or the
 * devices change, and the notice about it. `switched` tells when the switches requested so far are
 * done. Each takes at most `VOICE_OUTPUT_SWITCH_MS`. After `stop` nothing is switched, resumed or
 * reported, also when the context never closes.
 */
export function routeVoiceOutput(
  context: AudioContext,
  reports: VoiceOutputRouteReports,
  previous?: { choice: string; notice?: string },
) {
  const sink = context as SinkContext;
  // A new context already plays on the system default.
  let applied: string | undefined = "";
  let systemDefault: string | undefined;
  let reported: string | undefined;
  /** The notice that the owner can see. */
  let shown = previous?.notice ? { message: previous.notice, choice: previous.choice } : undefined;
  /** Whether nothing was shown since the last withdrawal. */
  let withdrawn = false;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  let paused = false;
  // A replacement must run at once; nobody else waits for its first start.
  let started = previous !== undefined || context.state === "running";
  let avoided = previous?.choice;
  let avoidedDevices: string | undefined;
  /** The stream was dropped and has no speaker yet. */
  let silent = false;
  let stopped = false;
  const closed = () => stopped || context.state === "closed";
  const problem = (message: string) => {
    if (closed() || reported === message) return;
    reported = message;
    // A notice says where replies play, which is no longer true.
    if (shown) withdraw(shown.choice);
    reports.problem(message);
  };
  const notice = (message: string, choice: string) => {
    // A newer choice is tried next and gives its own notice.
    if (closed() || chosenOutput() !== choice) return;
    if (shown?.message === message && shown.choice === choice) return;
    shown = { message, choice };
    withdrawn = false;
    reports.notice(message, choice);
  };
  const withdraw = (choice: string) => {
    shown = undefined;
    if (withdrawn) return;
    withdrawn = true;
    reports.notice("", choice);
  };
  const stop = () => {
    stopped = true;
    clearTimeout(resumeTimer);
    unsubscribe();
    navigator.mediaDevices?.removeEventListener?.("devicechange", onDevices);
  };

  const apply = async (devicesChanged: boolean) => {
    const startedAt = monotonicNow();
    const switchTo = (sinkId: string | { type: "none" }) =>
      withTimeout(
        sink.setSinkId!(sinkId),
        Math.max(0, VOICE_OUTPUT_SWITCH_MS - elapsedSince(startedAt)),
        "Audio output",
      );
    const outputs = await readOutputs();
    if (closed()) return;
    const saved = chosenOutput();
    if (shown && shown.choice !== saved) withdraw(saved);
    if (typeof sink.setSinkId !== "function") {
      if (saved) notice(VOICE_OUTPUT_NOTICES.unsupported, saved);
      return;
    }
    const listed = [...(outputs.ids ?? [])].sort().join("\n");
    avoidedDevices ??= listed;
    if (saved !== avoided || listed !== avoidedDevices) avoided = undefined;
    // A missing device is already marked unavailable in the speaker lists.
    const target =
      saved === avoided || (saved && outputs.ids && !outputs.ids.has(saved)) ? "" : saved;
    const defaultMoved =
      devicesChanged && (!outputs.systemDefault || outputs.systemDefault !== systemDefault);
    systemDefault = outputs.systemDefault;
    if (target === applied && (target || !defaultMoved)) return;
    const giveUp = () => {
      stop();
      const message = target ? VOICE_OUTPUT_NOTICES.selected : VOICE_OUTPUT_NOTICES.restarted;
      reports.stuck(saved, chosenOutput() === saved ? message : undefined);
    };
    try {
      // Setting the same id again does nothing, so the stream is dropped first.
      if (applied === target) {
        silent = true;
        await switchTo({ type: "none" });
        if (closed()) return;
      }
      await switchTo(target);
      if (closed()) return;
      applied = target;
      silent = false;
      reported = undefined;
      if (target || (shown && target === saved)) withdraw(saved);
    } catch (cause) {
      if (closed()) return;
      applied = undefined;
      if (cause instanceof TimeoutError) {
        giveUp();
        return;
      }
      try {
        await switchTo("");
        if (closed()) return;
        applied = "";
        silent = false;
        reported = undefined;
        if (target) notice(VOICE_OUTPUT_NOTICES.selected, saved);
      } catch (fallback) {
        if (closed()) return;
        // Without a speaker, start over: a new context may still play. Otherwise it is only
        // refused, not stuck, and an earlier speaker may still play.
        if (silent || fallback instanceof TimeoutError) giveUp();
        else problem(VOICE_OUTPUT_PROBLEMS.default);
      }
    }
  };
  // One change at a time: a slow failure must never undo a newer choice.
  let queue = Promise.resolve();
  const schedule = (devicesChanged: boolean) => {
    queue = queue
      .then(() => (closed() ? undefined : apply(devicesChanged)))
      .catch(() => problem(VOICE_OUTPUT_PROBLEMS.default));
  };
  const onSettings = () => schedule(false);
  const onDevices = () => {
    // A clock that did not come back may run on the devices that exist now.
    if (started && !paused && context.state !== "running" && !closed())
      void context.resume().catch(() => {});
    schedule(true);
  };

  const onState = () => {
    if (closed()) {
      stop();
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
    if (paused || !started || resumeTimer !== undefined) return;
    resumeTimer = setTimeout(() => {
      resumeTimer = undefined;
      if (context.state !== "running") problem(VOICE_OUTPUT_PROBLEMS.suspended);
    }, VOICE_OUTPUT_RESUME_MS);
    // The timer above reports a resume that never takes effect.
    void context.resume().catch(() => {});
  };

  const unsubscribe = subscribeVoiceSettings(onSettings);
  navigator.mediaDevices?.addEventListener?.("devicechange", onDevices);
  context.addEventListener("statechange", onState);
  schedule(false);
  if (previous) onState();
  // Freeze the output clock, including already queued samples. Input has its own clock.
  const setPaused = (value: boolean) => {
    if (closed() || paused === value) return;
    paused = value;
    if (!paused) return onState();
    clearTimeout(resumeTimer);
    resumeTimer = undefined;
    void context.suspend().catch(() => {
      if (paused && !closed()) problem(VOICE_OUTPUT_PROBLEMS.suspended);
    });
  };
  return {
    switched: () => queue,
    stop,
    setPaused,
    get paused() {
      return paused;
    },
  };
}

/**
 * The speaker end of voice playback: a routed context with its volume, then a meter of what is
 * really played. A stuck context is replaced by a new one, which opens on the system default, so
 * read `context` and `gain` again for each sound and use `start` before the first one.
 */
export class VoiceOutput {
  private live: {
    context: AudioContext;
    gain: GainNode;
    meter: AnalyserNode;
    route: ReturnType<typeof routeVoiceOutput>;
  };
  /** Every context it opened, with its closing. */
  private readonly contexts = new Map<AudioContext, Promise<void> | undefined>();
  private ended = false;

  constructor(
    private muted: boolean,
    private readonly reports: VoiceOutputReports & {
      /**
       * Called before the replacement, while `context` is still the old one: stop what is
       * scheduled on it. Its clock still tells how much was played.
       */
      replaced: () => void;
    },
  ) {
    this.live = this.open();
  }
  get context() {
    return this.live.context;
  }
  get gain() {
    return this.live.gain;
  }
  get meter() {
    return this.live.meter;
  }
  get paused() {
    return this.live.route.paused;
  }
  setPaused(value: boolean) {
    this.live.route.setPaused(value);
  }
  /** Whether every context it opened is really closed. */
  get closed() {
    return [...this.contexts.keys()].every((context) => context.state === "closed");
  }

  private open(previous?: { choice: string; notice?: string }) {
    const context = new AudioContext();
    this.contexts.set(context, undefined);
    const gain = context.createGain();
    gain.gain.value = this.muted ? 0 : 1;
    const meter = context.createAnalyser();
    meter.fftSize = 512;
    gain.connect(context.destination);
    // Beside the speaker path, not in it, so the meter can never silence a reply.
    gain.connect(meter);
    const route = routeVoiceOutput(
      context,
      {
        problem: this.reports.problem,
        notice: this.reports.notice,
        stuck: (choice, notice) => {
          if (this.ended) return;
          this.reports.replaced();
          // The owner can end voice while it handles this.
          if (this.ended) return;
          this.shut();
          try {
            this.live = this.open({ choice, notice });
          } catch {
            this.reports.problem(VOICE_OUTPUT_PROBLEMS.default);
            return;
          }
          if (notice) this.reports.notice(notice, choice);
        },
      },
      previous,
    );
    return { context, gain, meter, route };
  }

  /** Nothing is heard or switched from here on, also when the context never closes. */
  private shut() {
    const { context, gain, route } = this.live;
    if (this.contexts.get(context)) return;
    route.stop();
    gain.disconnect();
    const closing = context.state === "closed" ? Promise.resolve() : context.close();
    void closing.catch(() => {}); // `close` reports it.
    this.contexts.set(context, closing);
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.gain.gain.value = muted ? 0 : 1;
  }

  /**
   * Waits for a running switch, then for the clock, so no sound starts on another speaker. The
   * wait is as long as one switch may take, plus a moment in which a stuck output is replaced.
   */
  async start(signal: AbortSignal): Promise<void> {
    for (;;) {
      const { context, route } = this.live;
      const current = () => context === this.context && !this.contexts.get(context);
      // It could not be replaced.
      if (!current()) throw new Error(VOICE_OUTPUT_PROBLEMS.default);
      try {
        await voiceRuntimeDeadline(
          () =>
            withTimeout(route.switched(), VOICE_OUTPUT_SWITCH_MS + 250, "Audio output").catch(
              () => {},
            ),
          signal,
          START_MS,
        );
        if (current()) await voiceRuntimeDeadline(() => context.resume(), signal, START_MS);
      } catch (cause) {
        if (signal.aborted || current()) throw cause;
      }
      if (current()) return;
    }
  }

  /** Settles once every context is closed, which can take forever. It is silent at once. */
  close(): Promise<void> {
    this.ended = true;
    this.shut();
    return Promise.all(this.contexts.values()).then(() => {});
  }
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
